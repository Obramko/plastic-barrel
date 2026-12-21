import { describe, expect, it } from 'vitest';
import { daysLeft, keyDetail, parseKeyDetail, reminderAction } from './key-expiry.ts';

describe('daysLeft', () => {
  it('counts whole days to the date, negative once it has passed', () => {
    expect(daysLeft('2027-03-21', '2027-03-14')).toBe(7);
    expect(daysLeft('2027-03-21', '2027-03-21')).toBe(0);
    expect(daysLeft('2027-03-21', '2027-03-22')).toBe(-1);
  });
});

describe('reminderAction', () => {
  const until = '2027-03-21';

  it('waits until a month before the date', () => {
    expect(reminderAction(until, '2027-02-18', null)).toBe('none');
  });

  it('raises a reminder a month before the date', () => {
    expect(reminderAction(until, '2027-02-19', null)).toBe('raise');
  });

  it('keeps the month reminder until the week before', () => {
    expect(reminderAction(until, '2027-03-01', { raisedOn: '2027-02-19' })).toBe('none');
  });

  it('renews the month reminder a week before the date', () => {
    expect(reminderAction(until, '2027-03-14', { raisedOn: '2027-02-19' })).toBe('renew');
  });

  it('keeps a reminder raised within the last week', () => {
    expect(reminderAction(until, '2027-03-16', { raisedOn: '2027-03-14' })).toBe('none');
  });

  it('raises one reminder for a date already past, and never again', () => {
    expect(reminderAction(until, '2027-04-01', null)).toBe('raise');
    expect(reminderAction(until, '2027-04-02', { raisedOn: '2027-04-01' })).toBe('none');
  });

  it('raises a single week reminder for a date entered within a week', () => {
    expect(reminderAction(until, '2027-03-18', null)).toBe('raise');
    expect(reminderAction(until, '2027-03-19', { raisedOn: '2027-03-18' })).toBe('none');
  });
});

describe('keyDetail', () => {
  it('holds the date and the uses, and reads back', () => {
    const detail = keyDetail('2027-03-21', ['colour_suggestions']);
    expect(detail).toBe('2027-03-21 colour_suggestions');
    expect(parseKeyDetail(detail)).toEqual({ date: '2027-03-21', uses: ['colour_suggestions'] });
  });

  it('is the date alone when no use picks the connection', () => {
    expect(keyDetail('2027-03-21', [])).toBe('2027-03-21');
    expect(parseKeyDetail('2027-03-21')).toEqual({ date: '2027-03-21', uses: [] });
  });

  it('reads nothing from text it does not know', () => {
    expect(parseKeyDetail('junk')).toBeNull();
    expect(parseKeyDetail(null)).toBeNull();
  });
});
