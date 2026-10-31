import { describe, expect, it } from 'vitest';
import { announcesNothing, recipientsOf } from './recipients.ts';

const context = { onShift: ['whiskers'], atLocation: ['whiskers', 'socks'], admins: ['tiger'] };

describe('recipientsOf', () => {
  it('picks the people each choice names', () => {
    expect(recipientsOf({ recipients: 'nobody', groupChats: true }, context)).toEqual([]);
    expect(recipientsOf({ recipients: 'on_shift', groupChats: false }, context)).toEqual([
      'whiskers',
    ]);
    expect(recipientsOf({ recipients: 'location', groupChats: false }, context)).toEqual([
      'whiskers',
      'socks',
    ]);
    expect(recipientsOf({ recipients: 'admins', groupChats: false }, context)).toEqual(['tiger']);
    expect(
      recipientsOf(
        { recipients: { userIds: ['socks', 'socks', 'mittens'] }, groupChats: false },
        context,
      ),
    ).toEqual(['socks', 'mittens']);
  });

  it("'nobody' and no group chats stores nothing", () => {
    expect(announcesNothing({ recipients: 'nobody', groupChats: false })).toBe(true);
    expect(announcesNothing({ recipients: 'nobody', groupChats: true })).toBe(false);
    expect(announcesNothing({ recipients: 'admins', groupChats: false })).toBe(false);
  });
});
