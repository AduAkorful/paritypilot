import test from "node:test";
import assert from "node:assert/strict";
import { lpSharePercentage } from "../src/lp-share.js";
test("LP percentages use integer share fractions and disclose truncation",()=>{
 assert.deepEqual(lpSharePercentage(1n,2n),{units:500000,decimals:4,roundedDown:false});
 assert.deepEqual(lpSharePercentage(1n,3n),{units:333333,decimals:4,roundedDown:true});
 assert.deepEqual(lpSharePercentage(1n,100000000000000000000n),{units:0,decimals:4,roundedDown:true});
 assert.deepEqual(lpSharePercentage(0n,4n),{units:0,decimals:4,roundedDown:false});
 assert.equal(lpSharePercentage(0n,0n),null);
 const max=(1n<<128n)-1n;assert.deepEqual(lpSharePercentage(max,max),{units:1000000,decimals:4,roundedDown:false});
 for(const [a,b] of [[1n,0n],[2n,1n],[-1n,1n],[1n,1n<<128n]])assert.throws(()=>lpSharePercentage(a!,b!));
});
