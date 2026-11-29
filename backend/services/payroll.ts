import prisma from '../db';
import { round2 } from '../utils/money';
import { HEADS, systemHead, cashHead, post, unpost } from './ledger';
import { SaleError } from './sales';

/**
 * Salary and advance payments.
 *
 * Advance:  DR Employee Receivable / CR Cash          (ledger ADVANCE/<id>)
 * Salary:   DR Salary Expense (cost)                   (ledger SALARY/<id>)
 *           CR Employee Receivable (advances cleared)
 *           CR Cash (what is actually paid out)
 *
 * The screen sends one "deduction" figure = pending advances + other
 * deductions (absence etc.). Advances are cleared only when the deduction
 * covers all of them; the rest of the deduction reduces the salary cost.
 */

export type PayrollContext = { companyId: number | null };

const n = (v: any) => {
  const x = Number(v);
  return isFinite(x) ? x : 0;
};

async function findEmployee(ctx: PayrollContext, employeeId: number) {
  const emp = await prisma.employeeRec.findFirst({
    where: { id: employeeId, ...(ctx.companyId ? { companyId: ctx.companyId } : {}) },
  });
  if (!emp) throw new SaleError('Employee not found in this store.', 404);
  return emp;
}

export async function paySalary(ctx: PayrollContext, employeeId: number, body: any) {
  const emp = await findEmployee(ctx, employeeId);
  const salary = n(body.salaryAmount ?? body.baseSalary);
  const deduction = n(body.deduction);
  const incentive = n(body.extraIncentive);
  const otHours = n(body.overtimeHours);
  const otRate = n(body.overtimeRate);
  for (const [v, label] of [[salary, 'Salary'], [deduction, 'Deduction'], [incentive, 'Incentive'], [otHours, 'Overtime hours'], [otRate, 'Overtime rate']] as const) {
    if (v < 0) throw new SaleError(`${label} cannot be negative.`);
  }
  const overtime = round2(otHours * otRate);
  const gross = round2(salary + incentive + overtime);
  if (deduction > gross) throw new SaleError('Deductions cannot be more than the salary.');
  const month = body.month ? Number(body.month) : null;
  const year = body.year ? Number(body.year) : null;

  return prisma.$transaction(async (tx) => {
    const pending = await tx.empAdvanceSalary.findMany({ where: { employeeRecId: emp.id, status: 'PENDING_ADJUSTMENT' } });
    const pendingTotal = round2(pending.reduce((s, a) => s + a.amount, 0));
    const clearsAdvances = pendingTotal > 0 && deduction + 0.005 >= pendingTotal;
    const advanceAdjusted = clearsAdvances ? pendingTotal : 0;
    const otherDeduction = round2(deduction - advanceAdjusted);
    const expense = round2(gross - otherDeduction);
    const net = round2(expense - advanceAdjusted);

    const expHead = (await tx.expHead.findFirst({ where: { name: 'Salaries' } })) || (await tx.expHead.create({ data: { name: 'Salaries' } }));
    const expenseRecord = await tx.expenceRecord.create({
      data: {
        amount: expense,
        expHeadId: expHead.id,
        employeeId: emp.id,
        companyId: ctx.companyId ?? emp.companyId ?? null,
        remarks: `Salary of ${emp.name}${month ? ` for ${month}/${year}` : ''}`,
      },
    });

    const sal = await tx.empSalary.create({
      data: {
        employeeRecId: emp.id,
        salaryAmount: salary,
        deduction,
        extraIncentive: incentive,
        overtimeHours: otHours,
        overtimeRate: otRate,
        netAmount: net,
        advanceAdjusted,
        otherDeduction,
        expenseAmount: expense,
        expenceRecordId: expenseRecord.id,
        month,
        year,
        date: body.date ? new Date(body.date) : new Date(),
      },
    });

    if (clearsAdvances) {
      await tx.empAdvanceSalary.updateMany({
        where: { id: { in: pending.map(a => a.id) } },
        data: { status: 'ADJUSTED', adjustedAt: new Date(), adjustedBySalaryId: sal.id },
      });
    }

    await post(tx, {
      companyId: ctx.companyId ?? emp.companyId ?? null,
      refType: 'SALARY',
      refId: sal.id,
      description: `Salary Payment - ${emp.name}${month ? ` (${month}/${year})` : ''}`,
      lines: [
        { finHeadId: await systemHead(tx, HEADS.SALARY_EXPENSE), amount: expense, type: 'DR' },
        { finHeadId: await systemHead(tx, HEADS.EMPLOYEE_RECEIVABLE), amount: advanceAdjusted, type: 'CR' },
        { finHeadId: await cashHead(tx, body.finHeadId ? Number(body.finHeadId) : null), amount: net, type: 'CR' },
      ],
    });
    return sal;
  });
}

export async function giveAdvance(ctx: PayrollContext, employeeId: number, body: any) {
  const emp = await findEmployee(ctx, employeeId);
  const amount = round2(n(body.amount));
  if (amount <= 0) throw new SaleError('Enter an advance amount greater than zero.');
  return prisma.$transaction(async (tx) => {
    const adv = await tx.empAdvanceSalary.create({
      data: {
        employeeRecId: emp.id,
        amount,
        remarks: body.remarks || null,
        date: body.date ? new Date(body.date) : new Date(),
        status: 'PENDING_ADJUSTMENT',
      },
    });
    await post(tx, {
      companyId: ctx.companyId ?? emp.companyId ?? null,
      refType: 'ADVANCE',
      refId: adv.id,
      description: `Advance Salary - ${emp.name}`,
      lines: [
        { finHeadId: await systemHead(tx, HEADS.EMPLOYEE_RECEIVABLE), amount, type: 'DR' },
        { finHeadId: await cashHead(tx, body.finHeadId ? Number(body.finHeadId) : null), amount, type: 'CR' },
      ],
    });
    return adv;
  });
}

/** Deletes a salary payment entered by mistake; cleared advances become pending again. */
export async function deleteSalary(ctx: PayrollContext, salaryId: number) {
  const sal = await prisma.empSalary.findUnique({ where: { id: salaryId }, include: { employeeRec: true } });
  if (!sal || (ctx.companyId && sal.employeeRec.companyId !== ctx.companyId)) throw new SaleError('Salary record not found.', 404);
  return prisma.$transaction(async (tx) => {
    await unpost(tx, 'SALARY', sal.id);
    // Older records: no tag, matched by their old description.
    await tx.empAdvanceSalary.updateMany({
      where: { adjustedBySalaryId: sal.id },
      data: { status: 'PENDING_ADJUSTMENT', adjustedAt: null, adjustedBySalaryId: null },
    });
    if (sal.expenceRecordId) await tx.expenceRecord.deleteMany({ where: { id: sal.expenceRecordId } });
    await tx.empSalary.delete({ where: { id: sal.id } });
    return { success: true };
  });
}

/** Deletes an advance entered by mistake (only while it is still pending). */
export async function deleteAdvance(ctx: PayrollContext, advanceId: number) {
  const adv = await prisma.empAdvanceSalary.findUnique({ where: { id: advanceId }, include: { employeeRec: true } });
  if (!adv || (ctx.companyId && adv.employeeRec.companyId !== ctx.companyId)) throw new SaleError('Advance record not found.', 404);
  if (adv.status !== 'PENDING_ADJUSTMENT') throw new SaleError('This advance was already cleared by a salary payment. Delete that salary payment first.');
  return prisma.$transaction(async (tx) => {
    await unpost(tx, 'ADVANCE', adv.id);
    await tx.empAdvanceSalary.delete({ where: { id: adv.id } });
    return { success: true };
  });
}
