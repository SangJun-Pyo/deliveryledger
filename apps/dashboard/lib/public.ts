import 'server-only';
import { contracts } from './contracts';

/** Set on the public server: hides what needs endpoints that are not exposed. */
export const PUBLIC_MODE = process.env.PUBLIC_MODE === '1';
export const LAB_URL = process.env.LAB_URL || '';
export const HSK_RPC = process.env.HSK_TESTNET_RPC || 'https://testnet.hsk.xyz';
export const EXPLORER = contracts.explorer;
