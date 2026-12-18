/** Contratos do pareamento do Mobile Companion (código curto com expiração). */
import { apiJson } from './api';

export interface CompanionPairingTicket {
  code: string;
  pairingToken: string;
  hostUrl: string;
  expiresAtMs: number;
  used: boolean;
  ownerUserId: string;
}

export interface PairingTicketResponse {
  ticket: CompanionPairingTicket;
}

/** Gera um bilhete de pareamento ligado à sessão autenticada. */
export const createPairingTicket = (hostUrl: string): Promise<PairingTicketResponse> =>
  apiJson<PairingTicketResponse>('/assistant/mobile/pair/ticket', {
    method: 'POST',
    body: JSON.stringify({ hostUrl }),
  });
