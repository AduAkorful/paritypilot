import { walletAlertPreferenceMessage } from "@paritypilot/domain/wallet-alert-preferences";
import type { WalletReadChallenge } from "@paritypilot/domain/wallet-read";
import { readChallengeMessage } from "./read-auth";
import { requestWalletPurpose } from "./basket-auth";
export function alertSettingsChallengeMessage(c:WalletReadChallenge, expected:{wallet:string;audience:string;bodyHash:string}, now=Date.now()) {
  readChallengeMessage(c,expected,now);return walletAlertPreferenceMessage(c);
}
export function requestAlertSettings(input:{backend:string;wallet:string;body:Record<string,unknown>;signal:AbortSignal;sign:(message:string)=>Promise<Uint8Array>}) {
  return requestWalletPurpose(input,{challengePath:"/wallet/alert-settings/challenge",path:"/wallet/alert-settings",message:alertSettingsChallengeMessage});
}
