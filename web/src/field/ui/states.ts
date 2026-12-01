// Integer states and codes on the wire, shown as an alias word and a tone. The integer is stored and sent; this is display only.
import { EXCEPTION_SEVERITY } from '@backend/shared/state-codes';
import type { PhoneSyncLabel } from '../outbox/outboxRules';
import { PHONE_SYNC_WORD } from '../outbox/outboxRules';
import { KIND_LABEL_KEY } from '../supervisor/exceptionQueueModel';
import { say } from '../app/messages';
import type { Tone } from './kit';

export const syncBadge = (l: PhoneSyncLabel): { word: string; tone: Tone } =>
  ({ word: PHONE_SYNC_WORD[l], tone: l === 'sent' ? 'success' : l === 'sending' ? 'info' : l === 'held_for_review' ? 'warning' : l === 'refused' ? 'danger' : 'neutral' });

export const kindWord = (kind: number): string => say(KIND_LABEL_KEY[kind] ?? '');
export const severityBadge = (sev: number): { word: string; tone: Tone } =>
  sev === EXCEPTION_SEVERITY.act_now ? { word: 'Act now', tone: 'danger' } : sev === EXCEPTION_SEVERITY.warn ? { word: 'Warning', tone: 'warning' } : { word: 'Info', tone: 'info' };
