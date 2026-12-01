import { createHash } from 'node:crypto';
import { PublicKey, ComputeBudgetProgram, Transaction, VersionedTransaction, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js';
import { AccountLayout, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token';
import type { MarketAccount, SwapDirection } from '@pm-amm/sdk';
import { QUOTE_MAX_AGE_SECONDS } from '@paritypilot/domain';
import { loadNetworkConfig,openReadClient,assertDevnetSendAllowed,quoteSwap,minOutput,marketState } from '@paritypilot/protocol';
import { atomicJson,digest } from './proof/journal.js';
import { classifyQuoteSimulation } from './proof/quote-validation.js';

// Read-only diagnostic: public proof wallet, no keys, no send or sign APIs.
const walletValue=process.env.PARITY_QUOTE_WALLET;
const marketValue=process.env.PARITY_QUOTE_MARKET;
if(!walletValue||!marketValue)throw new Error('PARITY_QUOTE_WALLET and PARITY_QUOTE_MARKET are required.');
const wallet=new PublicKey(walletValue);
const cases=[{label:'explicit-devnet-market',market:new PublicKey(marketValue).toBase58()}];
const sizes=[100_000,1_000_000,5_000_000];
const dirs:SwapDirection[]=['usdcToYes','usdcToNo'];
const safeError=(e:unknown)=> e instanceof Error ? e.message.replace(/https?:\/\/\S+/g,'[redacted endpoint]') : 'Unknown error';
const now=()=>Math.floor(Date.now()/1000), sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
async function main(){
 const network=loadNetworkConfig(),{client,connection}=openReadClient(network),genesis=await connection.getGenesisHash();assertDevnetSendAllowed({...network,genesisHash:genesis});
 const rows:Record<string,unknown>[]=[],startedAt=new Date().toISOString();
 const matrix=[...cases.flatMap(item=>dirs.flatMap(direction=>sizes.map(amount=>({item,direction,amount,delayMs:0})))),
  {item:cases[0]!,direction:'usdcToNo' as SwapDirection,amount:1_000_000,delayMs:2_000},
  {item:cases[0]!,direction:'usdcToNo' as SwapDirection,amount:1_000_000,delayMs:(QUOTE_MAX_AGE_SECONDS+2)*1000}];
 for(const {item,direction,amount,delayMs} of matrix){
  const attempt:Record<string,unknown>={market:item.market,label:item.label,direction,inputMicro:String(amount),requestedDelayMs:delayMs,status:'failed',simulationOnly:true};rows.push(attempt);
  try{
   const market=new PublicKey(item.market),yes=client.yesMint(market),no=client.noMint(market),outMint=direction==='usdcToYes'?yes:no;
   const yesAta=getAssociatedTokenAddressSync(yes,wallet),noAta=getAssociatedTokenAddressSync(no,wallet),outAta=direction==='usdcToYes'?yesAta:noAta;
   const snapshot=await connection.getMultipleAccountsInfoAndContext([market,outAta],{commitment:'confirmed'});
   const [rawMarket,rawBefore]=snapshot.value;if(!rawMarket||!rawMarket.owner.equals(client.programId))throw Error('Missing or wrong-owner market');
   const account=client.program.coder.accounts.decode('market',rawMarket.data) as MarketAccount;
   if(!account.collateralMint.equals(client.collateralMint)||!account.yesMint.equals(yes)||!account.noMint.equals(no))throw Error('Market mint identity mismatch');
   const quoteAt=now(),state=marketState(account,quoteAt),quote=quoteSwap(account,direction,amount,quoteAt),floor=minOutput(quote);
   if(!Number.isSafeInteger(quote.out)||quote.out<=0||!Number.isSafeInteger(floor)||floor<=0)throw Error('Invalid quote or floor');
   let before=0n;if(rawBefore){if(!rawBefore.owner.equals(TOKEN_PROGRAM_ID)||rawBefore.data.length!==AccountLayout.span)throw Error('Invalid pre-simulation outcome token account');const a=AccountLayout.decode(rawBefore.data);if(!a.mint.equals(outMint)||!a.owner.equals(wallet)||a.state!==1)throw Error('Outcome account identity mismatch');before=a.amount;}
   Object.assign(attempt,{quoteMicro:String(quote.out),minimumMicro:String(floor),feeMicro:String(quote.fee),quoteUnix:quoteAt,quoteSlot:snapshot.context.slot,secondsLeft:state.secondsLeft,price:state.price,liquidity:state.lEff,marketHash:sha(rawMarket.data)});
   if(delayMs)await new Promise(resolve=>setTimeout(resolve,delayMs));
   const ix=await client.ix.swap({signer:wallet,market,direction,amountIn:amount,minOutput:floor,creatorAuthority:account.authority,collateralMint:client.collateralMint});
   const block=await connection.getLatestBlockhash({commitment:'confirmed',minContextSlot:snapshot.context.slot});
   const tx=new Transaction({feePayer:wallet,recentBlockhash:block.blockhash}).add(ComputeBudgetProgram.setComputeUnitLimit({units:1_400_000}),createAssociatedTokenAccountIdempotentInstruction(wallet,yesAta,wallet,yes),createAssociatedTokenAccountIdempotentInstruction(wallet,noAta,wallet,no),ix);
   const message=new VersionedTransaction(tx.compileMessage());
   const simulated=await connection.simulateTransaction(message,{sigVerify:false,replaceRecentBlockhash:false,commitment:'confirmed',minContextSlot:snapshot.context.slot,accounts:{encoding:'base64',addresses:[outAta.toBase58(),SYSVAR_CLOCK_PUBKEY.toBase58()]}});
   const receivedAt=now(),freshAge=receivedAt-quoteAt;Object.assign(attempt,{simulationSlot:simulated.context.slot,receivedUnix:receivedAt,quoteAgeSeconds:freshAge,simulationError:simulated.value.err,units:simulated.value.unitsConsumed??null});
   if(simulated.value.err){attempt.status='simulation_failed';console.log(`${item.label} ${direction} ${amount}: simulation_failed`);continue;}
   const returned=simulated.value.accounts;if(!returned||returned.length!==2||!returned[0]||!returned[1])throw Error('Simulation accounts missing');
   const tokenInfo=returned[0],clockInfo=returned[1];if(tokenInfo.owner!==TOKEN_PROGRAM_ID.toBase58()||!Array.isArray(tokenInfo.data)||tokenInfo.data[1]!=='base64'||!Array.isArray(clockInfo.data)||clockInfo.data[1]!=='base64')throw Error('Invalid simulation account data');
   const bytes=Buffer.from(tokenInfo.data[0],'base64'),clock=Buffer.from(clockInfo.data[0],'base64');if(bytes.length!==AccountLayout.span||clock.length<40)throw Error('Invalid simulated token/clock size');
   const token=AccountLayout.decode(bytes);if(!token.owner.equals(wallet)||!token.mint.equals(outMint)||token.state!==1||token.amount<before)throw Error('Invalid simulated outcome balance');
   const after=await connection.getMultipleAccountsInfoAndContext([market,outAta],{commitment:'confirmed',minContextSlot:simulated.context.slot});const [afterMarket,afterOutcome]=after.value;const marketUnchanged=!!afterMarket&&afterMarket.owner.equals(client.programId)&&afterMarket.data.equals(rawMarket.data);const outcomeUnchanged=rawBefore===null?afterOutcome===null:!!afterOutcome&&afterOutcome.owner.equals(rawBefore.owner)&&afterOutcome.data.equals(rawBefore.data);const unchanged=marketUnchanged&&outcomeUnchanged;
   const actual=(token.amount-before).toString(),classification=classifyQuoteSimulation({quoteMicro:String(quote.out),minimumMicro:String(floor),actualMicro:actual,quoteSlot:snapshot.context.slot,simulationSlot:simulated.context.slot,marketUnchanged:unchanged,error:null,quoteAgeSeconds:freshAge,maxAgeSeconds:QUOTE_MAX_AGE_SECONDS});
   Object.assign(attempt,{actualMicro:actual,clockUnix:clock.readBigInt64LE(32).toString(),afterReadSlot:after.context.slot,marketUnchanged,outcomeUnchanged,...classification});
  }catch(e){attempt.status='error';attempt.reason=safeError(e);}
  console.log(`${item.label} ${direction} ${amount}: ${String(attempt.status)}`);
 }
 const body={schema:1,startedAt,finishedAt:new Date().toISOString(),network:{cluster:network.cluster,programId:network.programId,collateralMint:network.collateralMint,genesisHash:genesis},wallet:wallet.toBase58(),transactionsSigned:0,transactionsSent:0,quoteAcceptanceThreshold:null,cases:rows,notes:['Only successful simulations are measured; no finalized trade is represented.','Matching quote/simulation slots prove the same bank; unchanged market and outcome accounts across different slots are weaker and does not prove no transient concurrent changes.','Sell directions and near-expiry cases are not sampled; no acceptance tolerance is established. Delayed cases are diagnostic simulations and are never signed or sent.']};
 const filename=`evidence/quote-prospective-${startedAt.replace(/[:.]/g,'-')}.json`;atomicJson(filename,{...body,reportSeal:digest(body)});console.log(`Evidence: ${filename}`);
}
main().catch(e=>{console.error(safeError(e));process.exitCode=1});
