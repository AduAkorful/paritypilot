import test from 'node:test';
import assert from 'node:assert/strict';
import { nearExpiryWindow, simulationFollowsIntervention } from '../../proof/study-window.js';
test('near-expiry window waits, opens exactly at 45 seconds, and closes at eight seconds',()=>{
 assert.equal(nearExpiryWindow(954,1000),'wait');assert.equal(nearExpiryWindow(955,1000),'open');
 assert.equal(nearExpiryWindow(991,1000),'open');assert.equal(nearExpiryWindow(992,1000),'missed');
 assert.throws(()=>nearExpiryWindow(Number.NaN,1000),/clock/);
});

test('intervention simulation must use the finalized intervention bank or a later one',()=>{
 assert.equal(simulationFollowsIntervention(12,11),true);assert.equal(simulationFollowsIntervention(11,11),true);
 assert.equal(simulationFollowsIntervention(10,11),false);assert.equal(simulationFollowsIntervention(Number.NaN,11),false);assert.equal(simulationFollowsIntervention(-1,-1),false);
});
