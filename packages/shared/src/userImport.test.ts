import { describe, expect, it } from 'vitest';
import { parseCsv, parseImportRoles, readUserCsv, toCsv, USER_IMPORT_TEMPLATE } from './index.js';

describe('user CSV import', () => {
  it('parses quotes, commas, doubled quotes and CRLF', () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n1,2,3\r\n\r\n')).toEqual([
      ['a', 'b, c', 'say "hi"'],
      ['1', '2', '3'],
    ]);
    expect(parseCsv(toCsv([['x,y', 'line\nbreak']]))).toEqual([['x,y', 'line\nbreak']]);
  });

  it('maps common header spellings and reports unknown columns', () => {
    const parsed = readUserCsv('﻿Email Address,Full Name,Employee ID,Notes\nA@B.co,Ann,E1,x');
    expect(parsed.error).toBeNull();
    expect(parsed.ignoredColumns).toEqual(['Notes']);
    expect(parsed.rows[0]).toEqual({ email: 'A@B.co', name: 'Ann', employee_code: 'E1' });
  });

  it('needs an email column', () => {
    expect(readUserCsv('name\nAnn').error).toBe('The file needs an "email" column');
  });

  it('reads roles in any common separator', () => {
    expect(parseImportRoles('Manager; employee|admin')).toEqual({
      roles: ['employee', 'manager', 'admin'],
      unknown: [],
    });
    expect(parseImportRoles('boss').unknown).toEqual(['boss']);
  });

  it('ships a template that reads back cleanly', () => {
    const parsed = readUserCsv(USER_IMPORT_TEMPLATE);
    expect(parsed.error).toBeNull();
    expect(parsed.rows).toHaveLength(2);
  });
});
