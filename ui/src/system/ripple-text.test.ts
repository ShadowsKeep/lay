import { describe, expect, it } from 'vitest';
import { howText, opText, valueText, wakeText, whyText } from './ripple-text';

describe('ripple text', () => {
  it('words a value', () => {
    expect(valueText({ ops: ['update'], values: ['PAID'], valueUnknown: false })).toBe("'PAID'");
    expect(valueText({ ops: ['update'], values: [], valueUnknown: true })).toBe('decided at run time');
    expect(valueText({ ops: ['delete'], values: [], valueUnknown: false })).toBe('record removed');
  });

  it('keeps every stated value and says when there is also an unstated one', () => {
    expect(valueText({ ops: ['create'], values: ['A-1', 'A-2'], valueUnknown: false })).toBe("'A-1', 'A-2'");
    expect(valueText({ ops: ['update'], values: ['PAID'], valueUnknown: true })).toBe("'PAID', or decided at run time");
  });

  it('says nothing about a value when the code names no field', () => {
    expect(valueText({ ops: ['create'], values: [], valueUnknown: false })).toBe('');
  });

  it('never invents a purpose', () => {
    // Review Focus 4
    expect(whyText([])).toBe('no comment in code');
    expect(whyText(['Stop the reminders.'])).toBe('Stop the reminders.');
    expect(whyText(['One.', 'Two.'])).toBe('One. / Two.');
  });

  it('words the operation and the helper it went through', () => {
    expect(opText({ ops: ['update'], via: [['markPaid']] })).toBe('update (through markPaid)');
    expect(opText({ ops: ['create'], via: [[]] })).toBe('create');
    expect(opText({ ops: [], via: [[]] })).toBe('writes');
    expect(opText({ ops: ['create', 'update'], via: [['a', 'b'], ['c']] })).toBe('create, update (through a > b, c)');
  });

  it('words a relation', () => {
    expect(howText(['wakes', 'reads'])).toBe('wakes, reads');
  });

  it('words what wakes a function', () => {
    expect(wakeText({ kind: 'event', text: 'invoice.created' })).toBe('invoice.created');
    expect(wakeText({ kind: 'event', text: 'invoice.updated', onlyFields: ['status'] })).toBe('invoice.updated, only when status changes');
    expect(wakeText({ kind: 'cron', text: '0 9 * * 1-5', words: 'every Monday to Friday at 09:00' })).toBe('every Monday to Friday at 09:00 (0 9 * * 1-5)');
    expect(wakeText({ kind: 'cron', text: '* * * * *' })).toBe('* * * * *');
    expect(wakeText({ kind: 'route', text: 'GET /s/shipping/status' })).toBe('a call to GET /s/shipping/status');
    expect(wakeText({ kind: 'install', text: 'post-install' })).toBe('post-install');
  });
});

describe('what starts a subject', () => {
  it('words a sender and a caller', () => {
    expect(wakeText({ kind: 'sent', text: 'POST /orders', from: 'x' })).toBe('sent by POST /orders');
    expect(wakeText({ kind: 'call', text: '/pay', from: 'y' })).toBe('called by /pay');
  });
});
