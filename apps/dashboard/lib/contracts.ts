/** Addresses and deployment transactions. /proof checks each one against its receipt and the code on the chain. */
export const contracts = {
  chainId: 133,
  explorer: 'https://testnet-explorer.hskchain.net',
  board: { name: 'DeliveryBoard', address: '0x8f502F99b032bd8d74b002AEE4c64FEcE307348B', deployTx: '0xe7cc18b38ba9f1ae44d78cb6160c9ce49ef7f487a568736bb47855ed5ab41708' },
  registry: { name: 'EvidenceRegistry', address: '0xdbf8a80d6216707c4955696a1b40ad8e33950211', deployTx: '0x82df0e5916b9075fb65bf26e86995e95bf91f1ad7ac52ffe84678eabcef3a21e' },
  superseded: [{ name: 'DeliveryBoard (first version)', address: '0x78a4A277e844769F3676D5bd6d6E892697bC1144', deployTx: '0x2359e141f7f3990b9ef58c39dcca05133815b32917797725023a0e7df3441295', why: 'It could not record buyer decryption proofs.' }],
} as const;
