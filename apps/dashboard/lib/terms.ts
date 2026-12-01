/** Plain-language explanations, used by the tooltips. */
export const TERMS = {
  commitment: 'A promise that cannot be changed later. The seller publishes the fingerprint of its exact answer before it is paid, so a different answer can be noticed.',
  hash: 'A fingerprint of data. The same data always gives the same fingerprint, and the data cannot be worked out from it.',
  ciphertext: 'The answer in encrypted form. Everyone can see that it was posted; only the buyer can read it.',
  'decryption proof': 'The buyer shows what the encrypted answer says, in a way anyone can check, without giving away its private key.',
  'rule version': 'The fixed set of rules that decided the verdict. Version 1 used receipts only; version 3 uses what is on HSK Chain.',
  'rapid outflow': 'The seller passed on at least 70% of the money within 10 minutes. Normal for a reseller, so it is context and never a verdict.',
  SIMULATED: 'No real HSP payment was made and no token moved. It comes from our own offline stand-in for HSP.',
} as const;
export type TermName = keyof typeof TERMS;
