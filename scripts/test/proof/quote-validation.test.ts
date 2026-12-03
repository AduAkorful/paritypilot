import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyQuoteSimulation } from '../../proof/quote-validation.js';
const sample={quoteMicro:'1000000',actualMicro:'999000',minimumMicro:'990000',quoteSlot:10,simulationSlot:10,marketUnchanged:true,error:null,quoteAgeSeconds:1,maxAgeSeconds:5};
test('quotes report signed gaps and distinguish exact-bank from cross-bank evidence',()=>{
 assert.deepEqual(classifyQuoteSimulation(sample),{status:'same_bank',signedGapPpb:'-1000000'});
 assert.equal(classifyQuoteSimulation({...sample,simulationSlot:11}).status,'unchanged_market_cross_bank');
 assert.equal(classifyQuoteSimulation({...sample,actualMicro:'1001000'}).signedGapPpb,'1000000');
});
test('failed or changed-state simulations are excluded and impossible successful floors are refused',()=>{
 assert.equal(classifyQuoteSimulation({...sample,error:{failed:true},actualMicro:null}).status,'simulation_failed');
 assert.equal(classifyQuoteSimulation({...sample,marketUnchanged:false}).status,'state_changed_or_invalid');
 assert.equal(classifyQuoteSimulation({...sample,simulationSlot:9}).status,'state_changed_or_invalid');
 assert.equal(classifyQuoteSimulation({...sample,quoteAgeSeconds:6}).status,'stale_quote');
 assert.equal(classifyQuoteSimulation({...sample,quoteAgeSeconds:-1}).status,'stale_quote');
 assert.throws(()=>classifyQuoteSimulation({...sample,actualMicro:'989999'}),/floor/);
 assert.throws(()=>classifyQuoteSimulation({...sample,quoteMicro:'0'}),/floor/);
});
