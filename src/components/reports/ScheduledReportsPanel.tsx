import React, { useCallback, useEffect, useState } from 'react';
import { CalendarClock, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { appDialog } from '../../design-system';
import { Button, ModalBody, ModalFooter, ModalHeader, ModalShell } from '../common/ui';
import { ReportSchedule, financeControlsApi } from '../../services/financeControlsApi';
import { OPERATIONAL_REPORT_OPTIONS, SCHEDULE_KEY_BY_REPORT } from './OperationalReportsPanel';

function panelClass(): string {
  return 'rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900';
}

export const ScheduledReportsPanel: React.FC = () => {
  const { hasPermission } = useAuth();
  const canScheduleReports = hasPermission('reports:schedule');

  const [schedules, setSchedules] = useState<ReportSchedule[]>([]);
  const [availableReports, setAvailableReports] = useState<Array<{ key: string; label: string }>>([]);
  const [scheduleName, setScheduleName] = useState('');
  const [scheduleReport, setScheduleReport] = useState('trial_balance');
  const [scheduleFrequency, setScheduleFrequency] = useState('monthly');
  const [scheduleDay, setScheduleDay] = useState('1');
  const [scheduleRecipients, setScheduleRecipients] = useState('');

  const [editingSchedule, setEditingSchedule] = useState<ReportSchedule | null>(null);
  const [editScheduleName, setEditScheduleName] = useState('');
  const [editScheduleFreq, setEditScheduleFreq] = useState('monthly');
  const [editScheduleDay, setEditScheduleDay] = useState('1');
  const [editScheduleRecipients, setEditScheduleRecipients] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const run = useCallback(async (fn: () => Promise<void>) => {
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void run(async () => {
      const data = await financeControlsApi.listSchedules();
      setSchedules(data.schedules);
      setAvailableReports(data.availableReports);
    });
  }, [run]);

  const createSchedule = async () => {
    const recipients = scheduleRecipients
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    await run(async () => {
      await financeControlsApi.createSchedule({
        name: scheduleName.trim(),
        reportKey: scheduleReport,
        frequency: scheduleFrequency,
        dayOfMonth: Number(scheduleDay) || 1,
        recipients,
      });
      setScheduleName('');
      setScheduleRecipients('');
      const data = await financeControlsApi.listSchedules();
      setSchedules(data.schedules);
      setAvailableReports(data.availableReports);
      setNotice('Report schedule created.');
    });
  };

  const toggleScheduleActive = async (schedule: ReportSchedule) => {
    await run(async () => {
      await financeControlsApi.updateSchedule(schedule.id, { isActive: !schedule.is_active });
      const data = await financeControlsApi.listSchedules();
      setSchedules(data.schedules);
      setNotice(`Schedule "${schedule.name}" ${schedule.is_active ? 'paused' : 'resumed'}.`);
    });
  };

  const deleteSchedule = async (schedule: ReportSchedule) => {
    const ok = await appDialog.confirm({
      title: 'Delete Scheduled Report',
      message: `Delete the scheduled report "${schedule.name}"? This cannot be undone.`,
      confirmLabel: 'Delete Schedule',
      destructive: true,
    });
    if (!ok) return;
    await run(async () => {
      await financeControlsApi.deleteSchedule(schedule.id);
      const data = await financeControlsApi.listSchedules();
      setSchedules(data.schedules);
      setNotice(`Schedule "${schedule.name}" deleted.`);
    });
  };

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
          {notice}
        </div>
      )}

      <div className={panelClass()}>
        <h3 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">Create report schedule</h3>
        <div className="grid gap-2 min-[600px]:grid-cols-2">
          <input
            className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            placeholder="Schedule name"
            aria-label="Schedule name"
            value={scheduleName}
            onChange={e => setScheduleName(e.target.value)}
          />
          <select
            className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            aria-label="Report to schedule"
            value={scheduleReport}
            onChange={e => setScheduleReport(e.target.value)}
          >
            {(availableReports.length
              ? availableReports
              : OPERATIONAL_REPORT_OPTIONS.map(o => ({ key: SCHEDULE_KEY_BY_REPORT[o.key] ?? o.key, label: o.label }))
            ).map(r => (
              <option key={r.key} value={r.key}>{r.label}</option>
            ))}
          </select>
          <select
            className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            aria-label="Schedule frequency"
            value={scheduleFrequency}
            onChange={e => setScheduleFrequency(e.target.value)}
          >
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly</option>
          </select>
          <input
            className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            placeholder="Day of month (1-28)"
            aria-label="Day of month"
            value={scheduleDay}
            onChange={e => setScheduleDay(e.target.value)}
          />
          <input
            className="rounded border border-slate-300 px-2 py-1 text-xs min-[600px]:col-span-2 dark:border-slate-700 dark:bg-slate-950"
            placeholder="Recipients (comma separated)"
            aria-label="Recipients"
            value={scheduleRecipients}
            onChange={e => setScheduleRecipients(e.target.value)}
          />
        </div>
        <button
          type="button"
          className="mt-3 inline-flex items-center gap-1 rounded bg-brand-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-800 disabled:opacity-50"
          disabled={!canScheduleReports || loading}
          onClick={() => void createSchedule()}
        >
          <Plus size={13} /> Create schedule
        </button>
      </div>

      <div className={panelClass()}>
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">Schedules</h3>
          {canScheduleReports && (
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
              onClick={() =>
                void run(async () => {
                  const res = await financeControlsApi.runDueSchedules();
                  setNotice(`Ran ${res.results.length} due schedule(s).`);
                  const data = await financeControlsApi.listSchedules();
                  setSchedules(data.schedules);
                })
              }
            >
              <Play size={13} /> Run due
            </button>
          )}
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {schedules.map(s => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div>
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">{s.name}</p>
                <p className="text-xs text-slate-500">
                  {s.report_key} · {s.frequency} · next {new Date(s.next_run_at).toLocaleString()} · {s.recipients.length} recipient(s)
                </p>
              </div>
              {canScheduleReports && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded bg-brand-700 px-2 py-1 text-xs font-semibold text-white hover:bg-brand-800"
                    onClick={() =>
                      void run(async () => {
                        const res = await financeControlsApi.runSchedule(s.id);
                        setNotice(`Schedule ran (${res.run.status}) for ${res.run.recipientsCount} recipient(s).`);
                        const data = await financeControlsApi.listSchedules();
                        setSchedules(data.schedules);
                      })
                    }
                  >
                    <Play size={11} /> Run now
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
                    onClick={() => void toggleScheduleActive(s)}
                    title={s.is_active ? 'Pause this schedule' : 'Resume this schedule'}
                  >
                    {s.is_active ? <Pause size={11} /> : <Play size={11} />}
                    {s.is_active ? 'Pause' : 'Resume'}
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
                    onClick={() => {
                      setEditingSchedule(s);
                      setEditScheduleName(s.name);
                      setEditScheduleFreq(s.frequency);
                      setEditScheduleDay(String(s.day_of_month ?? 1));
                      setEditScheduleRecipients(s.recipients.join(', '));
                    }}
                    title="Edit this schedule"
                  >
                    <Pencil size={11} /> Edit
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded border border-rose-300 px-2 py-1 text-xs font-semibold text-rose-700 dark:border-rose-900 dark:text-rose-300"
                    onClick={() => void deleteSchedule(s)}
                    title="Delete this schedule"
                  >
                    <Trash2 size={11} /> Delete
                  </button>
                </div>
              )}
            </div>
          ))}
          {schedules.length === 0 && <p className="py-3 text-xs text-slate-500">No schedules configured.</p>}
        </div>
      </div>

      <ModalShell
        open={Boolean(editingSchedule)}
        onClose={() => setEditingSchedule(null)}
        size="md"
        titleId="edit-schedule-title"
      >
        <ModalHeader
          titleId="edit-schedule-title"
          title="Edit Report Schedule"
          subtitle={editingSchedule?.name}
          icon={<CalendarClock className="h-4 w-4" />}
          tone="brand"
          onClose={() => setEditingSchedule(null)}
        />
        {editingSchedule && (
          <div className="flex min-h-0 flex-1 flex-col">
            <ModalBody className="space-y-3 text-body">
              <div>
                <label htmlFor="schedule-name" className="app-label">Schedule name</label>
                <input
                  id="schedule-name"
                  className="app-input"
                  value={editScheduleName}
                  onChange={e => setEditScheduleName(e.target.value)}
                  placeholder="Name"
                />
              </div>
              <div>
                <label htmlFor="schedule-frequency" className="app-label">Frequency</label>
                <select
                  id="schedule-frequency"
                  className="app-input"
                  value={editScheduleFreq}
                  onChange={e => setEditScheduleFreq(e.target.value)}
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly</option>
                </select>
              </div>
              <div>
                <label htmlFor="schedule-day" className="app-label">Day of month</label>
                <input
                  id="schedule-day"
                  className="app-input font-mono"
                  value={editScheduleDay}
                  onChange={e => setEditScheduleDay(e.target.value)}
                  placeholder="1–28"
                />
              </div>
              <div>
                <label htmlFor="schedule-recipients" className="app-label">Recipients</label>
                <input
                  id="schedule-recipients"
                  className="app-input"
                  value={editScheduleRecipients}
                  onChange={e => setEditScheduleRecipients(e.target.value)}
                  placeholder="Comma-separated email addresses"
                />
              </div>
            </ModalBody>
            <ModalFooter
              left={<span className="modal-status">Recipients receive the report automatically</span>}
              right={
                <div className="flex w-full min-[600px]:w-auto items-center gap-2">
                  <Button
                    variant="secondary"
                    onClick={() => setEditingSchedule(null)}
                    className="flex-1 min-[600px]:flex-initial"
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    className="flex-1 min-[600px]:flex-initial"
                    onClick={() =>
                      void run(async () => {
                        await financeControlsApi.updateSchedule(editingSchedule.id, {
                          name: editScheduleName.trim(),
                          frequency: editScheduleFreq as any,
                          dayOfMonth: Number(editScheduleDay) || 1,
                          recipients: editScheduleRecipients.split(',').map(s => s.trim()).filter(Boolean),
                        });
                        setEditingSchedule(null);
                        const data = await financeControlsApi.listSchedules();
                        setSchedules(data.schedules);
                        setNotice('Schedule updated.');
                      })
                    }
                  >
                    Save Schedule
                  </Button>
                </div>
              }
            />
          </div>
        )}
      </ModalShell>
    </div>
  );
};
