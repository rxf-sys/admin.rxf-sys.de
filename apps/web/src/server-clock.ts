/** How far the clock of the server is ahead of this device's, which can be minutes off. */
let ahead = 0;

/** The live connection hands on what the server says when it greets. */
export function setServerTime(now: number): void {
  ahead = now - Date.now();
}

/** What time it is for the server, to compare with the times it sends. */
export const serverNow = (): number => Date.now() + ahead;
