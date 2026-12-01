/** Near-expiry trades are only created inside a bounded pre-expiry window. */
export function nearExpiryWindow(now: number, expiry: number): 'wait' | 'open' | 'missed' {
 if (!Number.isSafeInteger(now) || !Number.isSafeInteger(expiry)) throw Error('Invalid near-expiry clock');
 if (now < expiry - 45) return 'wait';
 if (now >= expiry - 8) return 'missed';
 return 'open';
}
/** Simulation cannot stand in for post-intervention behavior on an earlier bank. */
export function simulationFollowsIntervention(simulationSlot: number, finalizedSlot: number): boolean {
 return Number.isSafeInteger(simulationSlot) && Number.isSafeInteger(finalizedSlot) && simulationSlot >= 0 && finalizedSlot >= 0 && simulationSlot >= finalizedSlot;
}
