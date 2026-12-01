import { PublicKey, ComputeBudgetProgram, Transaction, VersionedTransaction, SYSVAR_CLOCK_PUBKEY, type TransactionInstruction, type AccountInfo } from '@solana/web3.js';
import { AccountLayout, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token';
import type { MarketAccount, SwapDirection } from '@pm-amm/sdk';
import { QUOTE_MAX_AGE_SECONDS } from '@paritypilot/domain';
import { loadNetworkConfig,openReadClient,assertDevnetSendAllowed,quoteSwap,minOutput } from '@paritypilot/protocol';
import { atomicJson,digest } from './proof/journal.js';
const walletValue=process.env.PARITY_QUOTE_WALLET;
const marketValue=process.env.PARITY_QUOTE_MARKET;
if(!walletValue||!marketValue)throw new Error('PARITY_QUOTE_WALLET and PARITY_QUOTE_MARKET are required.');
const wallet=new PublicKey(walletValue);
const market=new PublicKey(marketValue);
const safeError=(e:unknown)=>e instanceof Error?e.message.replace(/https?:\/\/\S+/g,'[redacted endpoint]'):'Unknown error';
const now=()=>Math.floor(Date.now()/1000);
const originalEqual=(a:AccountInfo<Buffer>|null,b:AccountInfo<Buffer>|null)=>a===null?b===null:!!b&&a.owner.equals(b.owner)&&a.data.equals(b.data);
async function main(){
 const network=loadNetworkConfig(),{client,connection}=openReadClient(network),genesis=await connection.getGenesisHash();assertDevnetSendAllowed({...network,genesisHash:genesis});
 const startedAt=new Date().toISOString(),yes=client.yesMint(market),no=client.noMint(market),yesAta=getAssociatedTokenAddressSync(yes,wallet),noAta=getAssociatedTokenAddressSync(no,wallet),collAta=getAssociatedTokenAddressSync(client.collateralMint,wallet),addresses=[market,collAta,yesAta,noAta];
 const results:Record<string,unknown>[]=[];
 for(const direction of ['usdcToYes','usdcToNo'] as const)for(const kind of ['sell_after_buy','price_change'] as const){
  const result:Record<string,unknown>={kind,direction,market:market.toBase58(),status:'error',simulationOnly:true};results.push(result);
  try{
   const snapshot=await connection.getMultipleAccountsInfoAndContext(addresses,{commitment:'confirmed'}),[rawMarket,rawCollateral,rawYes,rawNo]=snapshot.value;
   if(!rawMarket||!rawMarket.owner.equals(client.programId)||!rawCollateral)throw Error('Missing market or collateral account');
   const account=client.program.coder.accounts.decode('market',rawMarket.data) as MarketAccount;
   if(!account.collateralMint.equals(client.collateralMint)||!account.yesMint.equals(yes)||!account.noMint.equals(no))throw Error('Market identity mismatch');
   const targetMint=direction==='usdcToYes'?yes:no, rawTarget=direction==='usdcToYes'?rawYes:rawNo;
   function tokenAmount(info:AccountInfo<Buffer>|null,mint:PublicKey){if(!info)return 0n;if(!info.owner.equals(TOKEN_PROGRAM_ID)||info.data.length!==AccountLayout.span)throw Error('Invalid token account');const a=AccountLayout.decode(info.data);if(!a.owner.equals(wallet)||!a.mint.equals(mint)||a.state!==1)throw Error('Invalid token identity');return a.amount;}
   const beforeTarget=tokenAmount(rawTarget,targetMint);tokenAmount(rawCollateral,client.collateralMint);
   const quoteAt=now(),firstAmount=kind==='price_change'?5_000_000:1_000_000,firstQuote=quoteSwap(account,direction,firstAmount,quoteAt);
   if(!Number.isSafeInteger(firstQuote.out)||firstQuote.out<=0||minOutput(firstQuote)<=0)throw Error('Invalid initial quote');
   const firstIx=await client.ix.swap({signer:wallet,market,direction,amountIn:firstAmount,minOutput:minOutput(firstQuote),creatorAuthority:account.authority,collateralMint:client.collateralMint});
   const prefix=[ComputeBudgetProgram.setComputeUnitLimit({units:1_400_000}),createAssociatedTokenAccountIdempotentInstruction(wallet,yesAta,wallet,yes),createAssociatedTokenAccountIdempotentInstruction(wallet,noAta,wallet,no),firstIx];
   async function simulate(instructions:TransactionInstruction[]){const block=await connection.getLatestBlockhash({commitment:'confirmed',minContextSlot:snapshot.context.slot});const tx=new Transaction({feePayer:wallet,recentBlockhash:block.blockhash}).add(...instructions);return connection.simulateTransaction(new VersionedTransaction(tx.compileMessage()),{sigVerify:false,replaceRecentBlockhash:false,commitment:'confirmed',minContextSlot:snapshot.context.slot,accounts:{encoding:'base64',addresses:[market.toBase58(),collAta.toBase58(),(direction==='usdcToYes'?yesAta:noAta).toBase58(),SYSVAR_CLOCK_PUBKEY.toBase58()]}});}
   const baseline=await simulate(prefix);if(baseline.value.err){Object.assign(result,{status:'baseline_failed',simulationError:baseline.value.err});continue;}
   function returned(sim:typeof baseline){const a=sim.value.accounts;if(!a||a.length!==4||a.some(x=>!x))throw Error('Simulation accounts missing');const unpack=(i:number)=>{const row=a[i]!;if(!Array.isArray(row.data)||row.data[1]!=='base64')throw Error('Invalid simulated encoding');return {owner:row.owner,data:Buffer.from(row.data[0],'base64')}};const m=unpack(0),c=unpack(1),t=unpack(2),clock=unpack(3);if(m.owner!==client.programId.toBase58()||c.owner!==TOKEN_PROGRAM_ID.toBase58()||t.owner!==TOKEN_PROGRAM_ID.toBase58()||clock.data.length<40)throw Error('Invalid simulated account owner');if(c.data.length!==AccountLayout.span||t.data.length!==AccountLayout.span)throw Error('Invalid simulated token layout');const collateral=AccountLayout.decode(c.data),outcome=AccountLayout.decode(t.data);if(collateral.state!==1||outcome.state!==1||!collateral.owner.equals(wallet)||!collateral.mint.equals(client.collateralMint)||!outcome.owner.equals(wallet)||!outcome.mint.equals(targetMint))throw Error('Simulated token identity mismatch');return {market:client.program.coder.accounts.decode('market',m.data) as MarketAccount,collateral:collateral.amount,outcome:outcome.amount,clock:Number(clock.data.readBigInt64LE(32))};}
   const first=returned(baseline),bought=first.outcome-beforeTarget;if(bought<=0n||bought>BigInt(Number.MAX_SAFE_INTEGER))throw Error('Invalid simulated purchase');
   let secondDirection:SwapDirection,secondAmount:number,secondQuote:number,secondFloor:number;
   if(kind==='sell_after_buy'){secondDirection=direction==='usdcToYes'?'yesToUsdc':'noToUsdc';secondAmount=Number(bought);const q=quoteSwap(first.market,secondDirection,secondAmount,first.clock);secondQuote=q.out;secondFloor=minOutput(q);}
   else {secondDirection=direction;secondAmount=1_000_000;const q=quoteSwap(account,secondDirection,secondAmount,quoteAt);secondQuote=q.out;secondFloor=minOutput(q);}
   if(!Number.isSafeInteger(secondQuote)||secondQuote<=0||!Number.isSafeInteger(secondFloor)||secondFloor<=0)throw Error('Invalid second quote');
   const secondIx=await client.ix.swap({signer:wallet,market,direction:secondDirection,amountIn:secondAmount,minOutput:secondFloor,creatorAuthority:account.authority,collateralMint:client.collateralMint});
   const combined=await simulate([...prefix,secondIx]);let diagnostic=combined;
   if(combined.value.err&&kind==='price_change'){
    const noFloor=await client.ix.swap({signer:wallet,market,direction:secondDirection,amountIn:secondAmount,minOutput:0,creatorAuthority:account.authority,collateralMint:client.collateralMint});diagnostic=await simulate([...prefix,noFloor]);
   }
   const post=await connection.getMultipleAccountsInfoAndContext(addresses,{commitment:'confirmed',minContextSlot:Math.max(baseline.context.slot,combined.context.slot,diagnostic.context.slot)});
   const unchanged=snapshot.value.every((v,i)=>originalEqual(v,post.value[i]??null));
   Object.assign(result,{quoteUnix:quoteAt,quoteSlot:snapshot.context.slot,baselineSlot:baseline.context.slot,combinedSlot:combined.context.slot,diagnosticSlot:diagnostic.context.slot,postReadSlot:post.context.slot,unchangedAccounts:unchanged,baselineClockUnix:first.clock,firstInputMicro:String(firstAmount),firstOutputMicro:bought.toString(),secondDirection,secondInputMicro:String(secondAmount),secondQuoteMicro:String(secondQuote),secondMinimumMicro:String(secondFloor),protectedSimulationError:combined.value.err,diagnosticSimulationError:diagnostic.value.err,diagnosticNoFloor:combined.value.err!==null&&kind==='price_change'});
   if(diagnostic.value.err){result.status='simulation_failed';continue;}
   const final=returned(diagnostic);const output=kind==='sell_after_buy'?final.collateral-first.collateral:final.outcome-first.outcome;
   if(output<0n)throw Error('Unexpected negative simulated output');
   const quoteAgeSeconds=now()-(kind==='sell_after_buy'?first.clock:quoteAt),withinFreshness=quoteAgeSeconds>=0&&quoteAgeSeconds<=QUOTE_MAX_AGE_SECONDS;
   Object.assign(result,{status:!unchanged?'state_changed_or_invalid':!withinFreshness?'stale_quote_diagnostic':'cross_bank_simulation',quoteAgeSeconds,withinFreshness,actualMicro:output.toString(),signedGapPpb:((output-BigInt(secondQuote))*1_000_000_000n/BigInt(secondQuote)).toString(),units:diagnostic.value.unitsConsumed??null,combinedClockUnix:final.clock});
  }catch(e){result.reason=safeError(e);}
  console.log(`${kind} ${direction}: ${String(result.status)}`);
 }
 const body={schema:1,startedAt,finishedAt:new Date().toISOString(),network:{cluster:network.cluster,programId:network.programId,collateralMint:network.collateralMint,genesisHash:genesis},wallet:wallet.toBase58(),transactionsSigned:0,transactionsSent:0,quoteAcceptanceThreshold:null,results,notes:['Two-stage diagnostic simulations do not demonstrate finalized trades or true concurrent transactions.','Comparisons use independently simulated transactions across banks; unchanged before/after accounts do not rule out transient changes.','If a protected stale quote fails, a separate minOutput-zero simulation is diagnostic only and cannot be signed or sent.']};
 const path=`evidence/quote-state-prospective-${startedAt.replace(/[:.]/g,'-')}.json`;atomicJson(path,{...body,reportSeal:digest(body)});console.log(`Evidence: ${path}`);
}
main().catch(e=>{console.error(safeError(e));process.exitCode=1});
