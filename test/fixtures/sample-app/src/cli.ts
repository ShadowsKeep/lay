import { readFileSync } from 'node:fs';
import path from 'path';
import { invoiceTotal } from './features/billing/invoices/total';
import { Role } from './models/types';

const file = path.resolve(process.argv[2] ?? 'amounts.json');
const amounts = JSON.parse(readFileSync(file, 'utf8')) as number[];
console.log(invoiceTotal(amounts, { id: 'cli', createdAt: new Date(0), name: 'CLI', email: 'cli@example.com', role: Role.Member }));
