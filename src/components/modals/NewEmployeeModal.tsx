import React, { useState } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { commercialApi } from '../../services/commercialApi';
import { EmployeeFilingStatus } from '../../types/accounting';
import { getCurrencySymbol } from '../../utils/currency';
import { Save, Users } from 'lucide-react';
import { ModalBody, ModalFooter, ModalHeader, ModalShell } from '../common/ui';

export const NewEmployeeModal: React.FC = () => {
  const { isNewEmployeeOpen, setIsNewEmployeeOpen, companyProfile, triggerShortcutNotice } = useAccounting();
  const { hasPermission } = useAuth();
  const canWriteEmployees = hasPermission('employees:write');
  const currencySymbol = getCurrencySymbol(companyProfile.currency);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [title, setTitle] = useState('');
  const [department, setDepartment] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [ssn, setSsn] = useState('');
  const [hireDate, setHireDate] = useState(new Date().toISOString().split('T')[0]);
  const [payType, setPayType] = useState<'hourly' | 'salary'>('hourly');
  const [payRate, setPayRate] = useState<string>('');
  const [payFrequency, setPayFrequency] = useState<'weekly' | 'biweekly' | 'semimonthly' | 'monthly'>('monthly');
  const [filingStatus, setFilingStatus] = useState<EmployeeFilingStatus>('single');
  const [w4Allowances, setW4Allowances] = useState<number>(0);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!isNewEmployeeOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const missing: string[] = [];
    if (!firstName.trim()) missing.push('First name');
    if (!lastName.trim()) missing.push('Last name');
    if (!title.trim()) missing.push('Job title');
    const numericPayRate = parseFloat(payRate);
    if (!payRate.trim() || !Number.isFinite(numericPayRate) || numericPayRate <= 0) {
      missing.push('Pay rate (> 0)');
    }
    if (missing.length > 0) {
      setErrorMsg(`Please complete: ${missing.join(', ')}.`);
      return;
    }
    if (!canWriteEmployees) {
      setErrorMsg('Your role cannot add employees.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const idLast4 = ssn ? ssn.slice(-4) : '';
      await commercialApi.createEmployee({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        jobTitle: title.trim() || null,
        department: department.trim() || null,
        email: email.trim() || null,
        phone: phone.trim() || null,
        hireDate,
        payType,
        payRate: numericPayRate,
        payFrequency,
        filingStatus,
        w4Allowances,
      });

      triggerShortcutNotice(
        `Enrolled ${firstName.trim()} ${lastName.trim()} in the employee directory${
          idLast4 ? ` (ID ending ${idLast4} recorded as masked)` : ''
        }`
      );
      setIsNewEmployeeOpen(false);
      setFirstName('');
      setLastName('');
      setTitle('');
      setDepartment('');
      setPayRate('');
      setEmail('');
      setPhone('');
      setSsn('');
    } catch (err: any) {
      const message = err?.message || 'Failed to add the employee';
      setErrorMsg(message);
      triggerShortcutNotice(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalShell
      open={isNewEmployeeOpen}
      onClose={() => setIsNewEmployeeOpen(false)}
      size="lg"
      variant="sheet"
      titleId="new-employee-title"
    >
      <ModalHeader
        title="Add employee"
        subtitle="Enroll an employee in payroll with tax and pay details"
        icon={<Users className="h-5 w-5" strokeWidth={1.8} />}
        onClose={() => setIsNewEmployeeOpen(false)}
        titleId="new-employee-title"
      />

      <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
        <ModalBody className="space-y-4 text-body">
          <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label htmlFor="employee-first-name" className="app-label">First name</label>
              <input
                id="employee-first-name"
                type="text"
                value={firstName}
                onChange={e => setFirstName(e.target.value)}
                placeholder="e.g. Chimwemwe"
                className="app-input"
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="employee-last-name" className="app-label">Last name</label>
              <input
                id="employee-last-name"
                type="text"
                value={lastName}
                onChange={e => setLastName(e.target.value)}
                placeholder="e.g. Phiri"
                className="app-input"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label htmlFor="employee-job-title" className="app-label">Job title</label>
              <input
                id="employee-job-title"
                type="text"
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder="e.g. Print operator"
                className="app-input"
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="employee-department" className="app-label">Department</label>
              <input
                id="employee-department"
                type="text"
                value={department}
                onChange={e => setDepartment(e.target.value)}
                placeholder="e.g. Production, Finishing"
                className="app-input"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="space-y-1">
              <label htmlFor="employee-pay-type" className="app-label">Pay type</label>
              <select
                id="employee-pay-type"
                value={payType}
                onChange={e => setPayType(e.target.value as 'hourly' | 'salary')}
                className="app-input"
              >
                <option value="hourly">Hourly rate</option>
                <option value="salary">Annual salary</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="employee-pay-rate" className="app-label">
                {payType === 'hourly' ? `Hourly rate (${currencySymbol}/hr)` : `Annual salary (${currencySymbol})`}
              </label>
              <input
                id="employee-pay-rate"
                type="number"
                step={payType === 'hourly' ? '0.01' : '100'}
                min="0.01"
                value={payRate}
                onChange={e => setPayRate(e.target.value)}
                placeholder={payType === 'hourly' ? 'e.g. 2500.00' : 'e.g. 4200000'}
                className="app-input text-right font-mono font-semibold tabular-nums"
                required
              />
            </div>

            <div className="space-y-1 min-[600px]:col-span-2">
              <label htmlFor="employee-pay-frequency" className="app-label">Pay frequency</label>
              <select
                id="employee-pay-frequency"
                value={payFrequency}
                onChange={e => setPayFrequency(e.target.value as any)}
                className="app-input"
              >
                <option value="monthly">Monthly (12/yr)</option>
                <option value="biweekly">Bi-weekly (26/yr)</option>
                <option value="weekly">Weekly (52/yr)</option>
                <option value="semimonthly">Semi-monthly (24/yr)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 min-[600px]:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label htmlFor="employee-filing-status" className="app-label">PAYE tax status</label>
              <select
                id="employee-filing-status"
                value={filingStatus}
                onChange={e => setFilingStatus(e.target.value as any)}
                className="app-input"
              >
                <option value="single">Resident — Standard PAYE</option>
                <option value="married">Married (Joint Declaration)</option>
                <option value="head_of_household">Exempt / Reduced Rate</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="employee-allowances" className="app-label">Tax dependents / allowances</label>
              <input
                id="employee-allowances"
                type="number"
                min="0"
                max="10"
                value={w4Allowances}
                onChange={e => setW4Allowances(parseInt(e.target.value) || 0)}
                placeholder="0"
                className="app-input text-right font-mono tabular-nums"
              />
            </div>
          </div>
        </ModalBody>

        <ModalFooter
          left={
            <span className={`modal-status ${errorMsg ? '!text-rose-600 dark:!text-rose-400' : ''}`}>
              {errorMsg || 'Employee details are saved to the HR directory'}
            </span>
          }
          onCancel={() => setIsNewEmployeeOpen(false)}
          submitLabel="Enroll employee"
          submitIcon={<Save className="h-3.5 w-3.5" />}
          busy={submitting}
          disabled={!canWriteEmployees}
        />
      </form>
    </ModalShell>
  );
};
