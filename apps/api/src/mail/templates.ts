import type { OutgoingEmail } from './mailer.js';

const footer = '\n\nIf you did not expect this email, you can ignore it.\n\nTicketManager';

export function inviteEmail(to: string, name: string, link: string): OutgoingEmail {
  return {
    kind: 'invite',
    to,
    subject: 'Your TicketManager account',
    text:
      `Hi ${name},\n\nAn account has been created for you in TicketManager, the expense management app.\n\n` +
      `Set your password here (the link works for 7 days):\n${link}` +
      footer,
  };
}

export function resetEmail(to: string, name: string, link: string): OutgoingEmail {
  return {
    kind: 'password_reset',
    to,
    subject: 'Reset your TicketManager password',
    text:
      `Hi ${name},\n\nWe received a request to reset your password.\n\n` +
      `Choose a new password here (the link works for 1 hour):\n${link}` +
      footer,
  };
}

/** Admin > Settings > Send test email. */
export function testEmail(to: string, sentBy: string): OutgoingEmail {
  return {
    kind: 'test',
    to,
    subject: 'TicketManager test email',
    text:
      `This is a test email from TicketManager, sent by ${sentBy}.\n\n` +
      'If you can read this in your inbox, email delivery works: invitations, password resets ' +
      'and notifications will reach people too.\n\nTicketManager',
  };
}
