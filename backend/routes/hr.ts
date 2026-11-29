import { Router } from 'express';
import prisma from '../db';
import bcrypt from 'bcryptjs';
import { getTenantFilter, getTenantCompanyId, AuthenticatedRequest, requireAdmin } from '../middleware/auth';
import { paySalary, giveAdvance, deleteSalary, deleteAdvance } from '../services/payroll';
import { SaleError } from '../services/sales';

const router = Router();

// Usernames reserved for the software-supplier Super Admin accounts. Store-level
// staff can never be created or renamed to these, which closes the privilege
// escalation where a store admin created a user named "admin"/"superadmin".
const RESERVED_USERNAMES = new Set(['admin', 'superadmin']);
function isReservedUsername(username?: string | null): boolean {
  return !!username && RESERVED_USERNAMES.has(username.trim().toLowerCase());
}

/** A job post the caller's store may use (its own or a shared one). */
async function postVisible(req: any, postId: number) {
  const companyId = getTenantCompanyId(req);
  return prisma.postRec.findFirst({
    where: { id: postId, ...(companyId ? { OR: [{ companyId }, { companyId: null }] } : {}) }
  });
}

// GET all posts
router.get('/posts', async (req, res) => {
  try {
    const tenantFilter = getTenantFilter(req);
    const posts = await prisma.postRec.findMany({
      where: tenantFilter.companyId ? {
        OR: [
          { companyId: tenantFilter.companyId },
          { companyId: null }
        ]
      } : {},
      include: {
        _count: {
          select: { employees: true }
        }
      }
    });
    res.json(posts);
  } catch (error: any) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST create post
router.post('/posts', async (req, res) => {
  try {
    const { title } = req.body;
    if (!title || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ error: 'Category title is required.' });
    }
    const tenantCompanyId = getTenantCompanyId(req);
    const post = await prisma.postRec.create({
      data: {
        title: title.trim(),
        companyId: tenantCompanyId || undefined
      }
    });
    res.status(201).json(post);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to create category' });
  }
});

// PUT update post
router.put('/posts/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { title } = req.body;
    if (!title || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ error: 'Category title is required.' });
    }
    if (!(await postVisible(req, Number(id)))) return res.status(404).json({ error: 'Category not found.' });
    const post = await prisma.postRec.update({
      where: { id: Number(id) },
      data: { title: title.trim() }
    });
    res.json(post);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to update category' });
  }
});

// DELETE delete post
router.delete('/posts/:id', async (req, res) => {
  try {
    const { id } = req.params;

    if (!(await postVisible(req, Number(id)))) return res.status(404).json({ error: 'Category not found.' });
    // Check if any employee is linked to this post
    const count = await prisma.employeeRec.count({
      where: { postRecId: Number(id) }
    });
    if (count > 0) {
      return res.status(400).json({ error: 'Cannot delete category: employees are assigned to it.' });
    }

    const post = await prisma.postRec.delete({
      where: { id: Number(id) }
    });
    res.json({ message: 'Category deleted successfully', post });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to delete category' });
  }
});

// GET all employees (supports /employees, /employees/dropdown, /dropdown, /list, /)
const fetchEmployeesHandler = async (req: any, res: any) => {
  try {
    const tenantFilter = getTenantFilter(req);
    const employees = await prisma.employeeRec.findMany({
      where: {
        role: { not: 'SUPER_ADMIN' },
        username: { not: 'superadmin' },
        ...(tenantFilter.companyId ? { companyId: tenantFilter.companyId } : {})
      },
      include: {
        postRec: true,
        permissions: true,
        salaries: { orderBy: { date: 'desc' } },
        advanceSalaries: { orderBy: { date: 'desc' } },
        attendance: { orderBy: { date: 'desc' } },
        sales: {
          orderBy: { date: 'desc' },
          include: { customerRec: true }
        },
        spotSales: {
          orderBy: { date: 'desc' },
          include: { customerRec: true }
        }
      },
      orderBy: { name: 'asc' }
    });
    const sanitized = employees.map(emp => {
      const { password, ...rest } = emp;
      return rest;
    });
    res.json(sanitized);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch employees' });
  }
};

router.get('/employees', fetchEmployeesHandler);
router.get('/employees/dropdown', fetchEmployeesHandler);
router.get('/employees/list', fetchEmployeesHandler);
router.get('/dropdown', fetchEmployeesHandler);
router.get('/list', fetchEmployeesHandler);
router.get('/', fetchEmployeesHandler);

// POST create employee
router.post('/employees', async (req, res) => {
  try {
    const { 
      name, phone, email, postRecId, empCNIC, address, joiningDate, 
      baseSalary, flatBonus, commissionRate, username, password, companyId, permissions 
    } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Employee name is required.' });
    }
    if (!postRecId) {
      return res.status(400).json({ error: 'Employee Category/Post is mandatory.' });
    }
    if (!(await postVisible(req, Number(postRecId)))) {
      return res.status(400).json({ error: 'The selected category/post was not found. Please re-select it.' });
    }
    for (const [v, label] of [[baseSalary, 'Base salary'], [flatBonus, 'Bonus'], [commissionRate, 'Commission rate']] as const) {
      if (v !== undefined && v !== null && v !== '' && (!isFinite(Number(v)) || Number(v) < 0)) {
        return res.status(400).json({ error: `${label} must be a number of 0 or more.` });
      }
    }

    // Check if username is already taken
    if (username && username.trim() !== '') {
      if (isReservedUsername(username)) {
        return res.status(400).json({ error: 'That username is reserved and cannot be used.' });
      }
      const existing = await prisma.employeeRec.findUnique({
        where: { username: username.trim() }
      });
      if (existing) {
        return res.status(400).json({ error: `Username "${username.trim()}" is already in use by another staff member.` });
      }
    }

    // Hash password if provided
    let hashedPassword = null;
    if (password && password.trim() !== '') {
      hashedPassword = await bcrypt.hash(password.trim(), 10);
    }

    const tenantCompanyId = getTenantCompanyId(req);
    const finalCompanyId = tenantCompanyId || (companyId ? Number(companyId) : undefined);

    const result = await prisma.$transaction(async (tx) => {
      const employee = await tx.employeeRec.create({
        data: {
          name: String(name).trim(),
          phone: phone || null,
          email: email || null,
          empCNIC: empCNIC || null,
          address: address || null,
          joiningDate: joiningDate ? new Date(joiningDate) : null,
          baseSalary: Number(baseSalary || 0),
          flatBonus: Number(flatBonus || 0),
          commissionRate: Number(commissionRate || 0),
          postRecId: Number(postRecId),
          username: username && username.trim() !== '' ? username.trim() : null,
          password: hashedPassword,
          role: 'EMPLOYEE',
          companyId: finalCompanyId
        }
      });

      // Save permissions if passed
      if (Array.isArray(permissions)) {
        for (const p of permissions) {
          const route = typeof p === 'string' ? p : p.pageRoute;
          const isAllowed = typeof p === 'string' ? true : Boolean(p.isAllowed);
          if (!route || !isAllowed) continue;

          await tx.userPermission.create({
            data: {
              employeeRecId: employee.id,
              userLoginId: employee.id,
              pageRoute: route,
              isAllowed: true
            }
          });
        }
      }

      const created = await tx.employeeRec.findUnique({
        where: { id: employee.id },
        include: { permissions: true, postRec: true }
      });
      if (created) {
        const { password: _p, ...clean } = created;
        return clean;
      }
      return created;
    });

    res.status(201).json(result);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to create employee' });
  }
});

// PUT update employee
router.put('/employees/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { 
      name, phone, email, postRecId, empCNIC, address, joiningDate, 
      baseSalary, flatBonus, commissionRate, username, password, companyId, permissions 
    } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Employee name is required.' });
    }
    if (!postRecId) {
      return res.status(400).json({ error: 'Employee Category/Post is mandatory.' });
    }
    if (!(await postVisible(req, Number(postRecId)))) {
      return res.status(400).json({ error: 'The selected category/post was not found. Please re-select it.' });
    }

    const empId = Number(id);

    // Tenant guard: the target employee must belong to the caller's company
    // (a Super Admin may edit any). This prevents editing another store's staff
    // and prevents unauthenticated password resets of privileged accounts.
    const tenantFilter = getTenantFilter(req);
    const target = await prisma.employeeRec.findFirst({ where: { id: empId, ...tenantFilter } });
    if (!target) {
      return res.status(404).json({ error: 'Employee not found or unauthorized' });
    }

    // Check username uniqueness if changed
    if (username && username.trim() !== '') {
      if (isReservedUsername(username)) {
        return res.status(400).json({ error: 'That username is reserved and cannot be used.' });
      }
      const existing = await prisma.employeeRec.findUnique({
        where: { username: username.trim() }
      });
      if (existing && existing.id !== empId) {
        return res.status(400).json({ error: `Username "${username.trim()}" is already in use by another staff member.` });
      }
    }

    const dataUpdate: any = {
      name: String(name).trim(),
      ...(req.body.isActive !== undefined ? { isActive: Boolean(req.body.isActive) } : {}),
      phone: phone || null,
      email: email || null,
      empCNIC: empCNIC || null,
      address: address || null,
      joiningDate: joiningDate ? new Date(joiningDate) : null,
      baseSalary: Number(baseSalary || 0),
      flatBonus: Number(flatBonus || 0),
      commissionRate: Number(commissionRate || 0),
      postRecId: Number(postRecId),
      username: username && username.trim() !== '' ? username.trim() : null
    };

    // Only a Super Admin may reassign an employee's company. Store users cannot
    // move staff between tenants.
    const callerTenant = getTenantCompanyId(req);
    if (companyId && callerTenant === null) {
      dataUpdate.companyId = Number(companyId);
    }

    if (password && password.trim() !== '') {
      dataUpdate.password = await bcrypt.hash(password.trim(), 10);
    }

    const result = await prisma.$transaction(async (tx) => {
      // 1. Update Employee Record
      await tx.employeeRec.update({
        where: { id: empId },
        data: dataUpdate
      });

      // 2. If permissions array is provided, replace user permissions
      if (Array.isArray(permissions)) {
        await tx.userPermission.deleteMany({
          where: { employeeRecId: empId }
        });

        for (const p of permissions) {
          const route = typeof p === 'string' ? p : p.pageRoute;
          const isAllowed = typeof p === 'string' ? true : Boolean(p.isAllowed);
          if (!route || !isAllowed) continue;

          await tx.userPermission.create({
            data: {
              employeeRecId: empId,
              userLoginId: empId,
              pageRoute: route,
              isAllowed: true
            }
          });
        }
      }

      const updated = await tx.employeeRec.findUnique({
        where: { id: empId },
        include: { permissions: true, postRec: true }
      });
      if (updated) {
        const { password: _p, ...clean } = updated;
        return clean;
      }
      return updated;
    });

    res.json(result);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to update employee' });
  }
});


// DELETE bulk delete. Never deletes the store's own admin login or the
// person deleting. Staff with history (sales, salaries, advances,
// attendance) are DEACTIVATED instead so that history is kept.
router.delete('/employees/bulk', async (req: AuthenticatedRequest, res) => {
  try {
    const { ids } = req.body;
    if (!ids || !Array.isArray(ids)) {
      return res.status(400).json({ error: 'Invalid employee IDs provided.' });
    }

    const staff = await prisma.employeeRec.findMany({
      where: { id: { in: ids.map((id: any) => Number(id)) }, role: { not: 'SUPER_ADMIN' }, ...getTenantFilter(req) },
      include: { _count: { select: { salaries: true, advanceSalaries: true, attendance: true, sales: true, spotSales: true, historyLogs: true } } }
    });

    let deletedCount = 0;
    let deactivatedCount = 0;
    const skipped: string[] = [];
    for (const e of staff) {
      if (e.role === 'ADMIN' || e.id === req.user?.id) {
        skipped.push(e.name);
        continue;
      }
      const history = Object.values(e._count).reduce((a: number, b: any) => a + Number(b || 0), 0);
      if (history > 0) {
        await prisma.employeeRec.update({ where: { id: e.id }, data: { isActive: false } });
        deactivatedCount++;
      } else {
        await prisma.$transaction([
          prisma.userPermission.deleteMany({ where: { employeeRecId: e.id } }),
          prisma.employeeRec.delete({ where: { id: e.id } }),
        ]);
        deletedCount++;
      }
    }

    const parts = [`${deletedCount} deleted`];
    if (deactivatedCount) parts.push(`${deactivatedCount} deactivated (they have sales or salary history, which is kept; they can no longer log in)`);
    if (skipped.length) parts.push(`not removed: ${skipped.join(', ')} (the store admin and your own login cannot be removed)`);
    res.json({ message: `Done: ${parts.join('; ')}.`, deletedCount, deactivatedCount, skipped });
  } catch (error: any) {
    console.error('[hr] bulk delete failed:', error);
    res.status(500).json({ error: 'Failed to perform bulk delete' });
  }
});

// POST process salary
function payrollError(res: any, error: any, fallback: string) {
  if (error instanceof SaleError || (error?.status && error.status < 500)) {
    return res.status(error.status || 400).json({ error: error.message });
  }
  console.error(`[hr] ${fallback}:`, error);
  return res.status(500).json({ error: fallback });
}

// POST pay salary (clears pending advances when the deduction covers them)
router.post('/employees/:id/salary', async (req, res) => {
  try {
    res.status(201).json(await paySalary({ companyId: getTenantCompanyId(req) }, Number(req.params.id), req.body));
  } catch (error: any) {
    payrollError(res, error, 'Failed to process salary');
  }
});

// POST pay salary (alternative route used by some screens)
router.post('/pay-salary', async (req, res) => {
  try {
    if (!req.body.employeeId) return res.status(400).json({ error: 'employeeId is required.' });
    res.status(201).json(await paySalary({ companyId: getTenantCompanyId(req) }, Number(req.body.employeeId), req.body));
  } catch (error: any) {
    payrollError(res, error, 'Failed to process salary payout');
  }
});

// POST give advance salary
router.post('/employees/:id/advance', async (req, res) => {
  try {
    res.status(201).json(await giveAdvance({ companyId: getTenantCompanyId(req) }, Number(req.params.id), req.body));
  } catch (error: any) {
    payrollError(res, error, 'Failed to process advance');
  }
});

// POST give advance salary (alternative route)
router.post('/advance', async (req, res) => {
  try {
    if (!req.body.employeeId) return res.status(400).json({ error: 'Valid employeeId and amount are required.' });
    res.status(201).json(await giveAdvance({ companyId: getTenantCompanyId(req) }, Number(req.body.employeeId), req.body));
  } catch (error: any) {
    payrollError(res, error, 'Failed to process advance');
  }
});

// DELETE a salary payment entered by mistake
router.delete('/salary/:id', requireAdmin, async (req, res) => {
  try {
    res.json(await deleteSalary({ companyId: getTenantCompanyId(req) }, Number(req.params.id)));
  } catch (error: any) {
    payrollError(res, error, 'Failed to delete salary record');
  }
});

// DELETE an advance entered by mistake (only while pending)
router.delete('/advance/:id', requireAdmin, async (req, res) => {
  try {
    res.json(await deleteAdvance({ companyId: getTenantCompanyId(req) }, Number(req.params.id)));
  } catch (error: any) {
    payrollError(res, error, 'Failed to delete advance');
  }
});

// POST clock-in
router.post('/clock-in', async (req, res) => {
  try {
    const { pinCode } = req.body;
    if (!pinCode) {
      return res.status(400).json({ error: 'PIN code is required' });
    }

    const employee = await prisma.employee.findUnique({
      where: { pinCode }
    });

    if (!employee) {
      return res.status(404).json({ error: 'Invalid PIN' });
    }

    // Check if already clocked in (has an active shift)
    const activeShift = await prisma.shift.findFirst({
      where: {
        employeeId: employee.id,
        clockOut: null
      }
    });

    if (activeShift) {
      return res.status(200).json({ employee, shift: activeShift });
    }

    const newShift = await prisma.shift.create({
      data: {
        employeeId: employee.id,
        clockIn: new Date()
      }
    });

    res.status(200).json({ employee, shift: newShift });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to clock in' });
  }
});

// POST clock-out
router.post('/clock-out', async (req, res) => {
  try {
    const { shiftId } = req.body;
    if (!shiftId) {
      return res.status(400).json({ error: 'Shift ID is required' });
    }

    const shift = await prisma.shift.findUnique({
      where: { id: Number(shiftId) }
    });

    if (!shift) {
      return res.status(404).json({ error: 'Shift not found' });
    }

    const clockOut = new Date();
    const diffMs = clockOut.getTime() - new Date(shift.clockIn).getTime();
    const totalHours = Math.round((diffMs / (1000 * 60 * 60)) * 100) / 100;

    const updatedShift = await prisma.shift.update({
      where: { id: Number(shiftId) },
      data: {
        clockOut,
        totalHours
      }
    });
    res.status(200).json(updatedShift);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to clock out' });
  }
});

// Helper to seed AttendanceStatus records dynamically
async function ensureAttendanceStatuses() {
  const defaultStatuses = [
    { id: 1, status: 'Present' },
    { id: 2, status: 'Absent' },
    { id: 3, status: 'Leave' },
    { id: 4, status: 'Late' },
    { id: 5, status: 'Half-Day' }
  ];
  for (const ds of defaultStatuses) {
    const exists = await prisma.attandenceStatus.findUnique({ where: { id: ds.id } });
    if (!exists) {
      await prisma.attandenceStatus.create({ data: ds });
    }
  }
}

// Helper to map statusText value to statusId
const mapStatusToId = (statusText: string): number => {
  switch (statusText) {
    case 'PRESENT': return 1;
    case 'ABSENT': return 2;
    case 'LEAVE': return 3;
    case 'LATE': return 4;
    case 'HALFDAY': return 5;
    default: return 1;
  }
};

// GET /api/hr/attendance?date=YYYY-MM-DD
router.get('/attendance', async (req, res) => {
  try {
    const { date } = req.query;
    if (!date) {
      return res.status(400).json({ error: 'date query parameter is required (YYYY-MM-DD).' });
    }

    await ensureAttendanceStatuses();

    const queryDate = new Date(date as string);
    const startOfDay = new Date(queryDate.setHours(0, 0, 0, 0));
    const endOfDay = new Date(queryDate.setHours(23, 59, 59, 999));

    const tenantFilter = getTenantFilter(req);
    const logged = await prisma.empAttandence.findMany({
      where: {
        date: {
          gte: startOfDay,
          lte: endOfDay
        },
        employeeRec: tenantFilter.companyId ? { companyId: tenantFilter.companyId } : undefined
      },
      include: {
        status: true
      }
    });

    const employees = await prisma.employeeRec.findMany({
      where: {
        role: { not: 'SUPER_ADMIN' },
        username: { not: 'superadmin' },
        ...(tenantFilter.companyId ? { companyId: tenantFilter.companyId } : {})
      },
      include: { postRec: true }
    });

    const result = employees.map(emp => {
      const match = logged.find(l => l.employeeRecId === emp.id);
      return {
        id: match ? match.id : undefined,
        employeeRecId: emp.id,
        employeeName: emp.name,
        employeeCategory: emp.postRec?.title || 'Staff',
        statusText: match ? (match.statusText || match.status?.status?.toUpperCase() || 'PRESENT') : 'PRESENT',
        lateMinutes: match ? (match.lateMinutes || 0) : 0
      };
    });

    res.json(result);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch attendance' });
  }
});

// POST /api/hr/attendance
router.post('/attendance', async (req, res) => {
  try {
    const { date, records } = req.body;
    if (!date || !records || !Array.isArray(records)) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) and records array are required.' });
    }

    await ensureAttendanceStatuses();

    const targetDate = new Date(date);
    const startOfDay = new Date(targetDate.setHours(0, 0, 0, 0));
    const endOfDay = new Date(targetDate.setHours(23, 59, 59, 999));

    const results = [];
    for (const rec of records) {
      const { employeeRecId, statusText, lateMinutes } = rec;
      const statusId = mapStatusToId(statusText);

      const existing = await prisma.empAttandence.findFirst({
        where: {
          employeeRecId: Number(employeeRecId),
          date: {
            gte: startOfDay,
            lte: endOfDay
          }
        }
      });

      if (existing) {
        const updated = await prisma.empAttandence.update({
          where: { id: existing.id },
          data: {
            statusId,
            statusText,
            lateMinutes: Number(lateMinutes || 0)
          }
        });
        results.push(updated);
      } else {
        const created = await prisma.empAttandence.create({
          data: {
            date: new Date(date),
            employeeRecId: Number(employeeRecId),
            statusId,
            statusText,
            lateMinutes: Number(lateMinutes || 0)
          }
        });
        results.push(created);
      }
    }

    res.json({ message: 'Attendance records saved successfully', count: results.length });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to save attendance' });
  }
});

// GET /api/hr/attendance/monthly-summary?month=MM&year=YYYY
router.get('/attendance/monthly-summary', async (req, res) => {
  try {
    const { month, year } = req.query;
    if (!month || !year) {
      return res.status(400).json({ error: 'month (MM) and year (YYYY) are required.' });
    }

    const m = Number(month);
    const y = Number(year);

    const startDate = new Date(y, m - 1, 1, 0, 0, 0, 0);
    const endDate = new Date(y, m, 0, 23, 59, 59, 999);

    const tenantFilter = getTenantFilter(req);
    const employees = await prisma.employeeRec.findMany({
      where: {
        role: { notIn: ['SUPER_ADMIN', 'ADMIN'] },
        username: { notIn: ['admin', 'superadmin'] },
        ...tenantFilter
      },
      include: {
        postRec: true,
        attendance: {
          where: {
            date: {
              gte: startDate,
              lte: endDate
            }
          },
          include: {
            status: true
          }
        }
      }
    });

    const summary = employees.map(emp => {
      const atts = emp.attendance || [];
      
      const totalPresents = atts.filter(a => (a.statusText || a.status?.status?.toUpperCase()) === 'PRESENT').length;
      const totalAbsents = atts.filter(a => (a.statusText || a.status?.status?.toUpperCase()) === 'ABSENT').length;
      const totalLeaves = atts.filter(a => (a.statusText || a.status?.status?.toUpperCase()) === 'LEAVE').length;
      const totalLates = atts.filter(a => (a.statusText || a.status?.status?.toUpperCase()) === 'LATE').length;
      const totalHalfDays = atts.filter(a => (a.statusText || a.status?.status?.toUpperCase()) === 'HALFDAY').length;

      return {
        employeeRecId: emp.id,
        employeeName: emp.name,
        employeeCategory: emp.postRec?.title || 'Staff',
        totalPresents,
        totalAbsents,
        totalLeaves,
        totalLates,
        totalHalfDays
      };
    });

    res.json(summary);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch summary' });
  }
});

export default router;

