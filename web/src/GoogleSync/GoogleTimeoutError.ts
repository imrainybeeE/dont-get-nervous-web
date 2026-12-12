// A Drive timeout, apart from GoogleTransport.ts so the app can recognise one without loading the transport.
import { RemoteStoreError } from "../Storage/index.ts";

export class GoogleTimeoutError extends RemoteStoreError {
  constructor() {
    super({ kind: "network", message: "Google Drive isn't responding, your work is saved on this device." });
    this.name = "GoogleTimeoutError";
  }
}
