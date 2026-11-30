'use client';

import { DragEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { format, startOfWeek, startOfMonth, addDays, addWeeks, addMonths, isToday, startOfDay, endOfMonth, getDay, isBefore, differenceInCalendarDays } from 'date-fns';
import Modal from '@/components/Modal';
import TaskForm, { TaskFormData } from '@/components/TaskForm';
import EventForm, { EventFormData } from '@/components/EventForm';
import EisenhowerMatrix from '@/components/EisenhowerMatrix';
import PlanSheet, { PlanTarget } from '@/components/PlanSheet';
import { useToast } from '@/components/Toast';
import SuggestControlsComponent from '@/components/SuggestControls';
import { FilterButton, SortButton, FilterDef, multiLevelSort, usePersistedSortLevels, usePersistedFilters, matchesFilter, isFilterActive } from '@/components/ViewControls';
import { createEvent, createTask, deleteEvent, deleteTask, markTaskDone, planOccurrence, updateEventData, updateTaskData, useDomains, useEnergySettings, useEvents, useHabits, useProjects, useTasks, useVisibleFilterPresets } from '@/lib/hooks';
import { isNamedDays, liveOccurrenceDue, occurrenceWindowStart, recurrenceKind, upcomingOccurrences, Occurrence } from '@/lib/recurrence';
import { occurrenceKey } from '@/lib/suggest';
import { cyclesMissed, isMissedPlan, isPressingBlocked, isStrandedBlocked } from '@/lib/scoring';
import { needsTriageNag } from '@/lib/notifications';
import { Task, Event } from '@/types';
import { FilterPreset } from '@/lib/db';
import { getDueDateColor, getDueSoonLabel, getPriorityDotColor, getTaskPriorityBorder, getTaskPriorityColor, levelLabel, levelRank } from '@/lib/colors';
import { parseLocalDate, toDateString } from '@/lib/dates';
import { DEFAULT_SUGGEST_CONTROLS, SUGGEST_PRESETS, SuggestControls, WeekDayInfo, suggestNextTask, suggestWeekSchedule, applyPreset as applySuggestPreset } from '@/lib/suggest';
import { tasksForDay } from '@/lib/schedule';
import { getPreference, savePreference } from '@/lib/store';
import { useLiveQuery } from '@/lib/live-query';
import { getTodayString } from '@/lib/dates';
import { habitLoadByDay } from '@/lib/habit-load';
import type { SuggestPreset } from '@/lib/suggest';

type MainView = 'triage' | 'planning' | 'matrix';
type TriageTab = 'needsDetails' | 'blocked' | 'missed' | 'overdue' | 'archived';
type CalendarView = 'day' | 'week' | 'month';

const PLAN_FILTERS: FilterDef[] = [
  {
    key: 'priority', label: 'Priority',
    options: [
      { value: 'all', label: 'All Priorities' },
      { value: '1 - Urgent', label: 'Essential' },
      { value: '2 - High', label: 'High' },
      { value: '3 - Normal', label: 'Normal' },
      { value: '4 - Low', label: 'Low' },
      { value: '5 - Optional', label: 'Optional' },
    ],
  },
  {
    key: 'urgency', label: 'Urgency',
    options: [
      { value: 'all', label: 'All Urgency' },
      { value: '1 - Critical', label: 'Critical' },
      { value: '2 - High', label: 'High' },
      { value: '3 - Normal', label: 'Normal' },
      { value: '4 - Low', label: 'Low' },
      { value: '5 - Someday', label: 'Someday' },
    ],
  },
  {
    key: 'actionPoints', label: 'Action Points',
    options: [
      { value: 'all', label: 'All' },
      { value: 'low', label: 'Low (1-2)' },
      { value: 'med', label: 'Medium (3-4)' },
      { value: 'high', label: 'High (5)' },
    ],
  },
  {
    key: 'recurrence', label: 'Recurrence',
    options: [
      { value: 'all', label: 'All' },
      { value: 'None', label: 'One-time' },
      { value: 'recurring', label: 'Recurring' },
    ],
  },
  {
    key: 'dueDate', label: 'Due Date',
    options: [
      { value: 'all', label: 'All' },
      { value: 'overdue', label: 'Overdue' },
      { value: 'today', label: 'Due Today' },
      { value: 'this-week', label: 'This Week' },
      { value: 'next-two-weeks', label: 'Next Two Weeks' },
      { value: 'this-month', label: 'This Month' },
      { value: 'has-due-date', label: 'Has Due Date' },
      { value: 'no-due-date', label: 'No Due Date' },
    ],
  },
];

const PLAN_COLUMNS = [
  { key: 'taskName', label: 'Task' },
  { key: 'taskPriority', label: 'Priority' },
  { key: 'urgency', label: 'Urgency' },
  { key: 'dueDate', label: 'Due' },
  { key: 'domain', label: 'Domain' },
  { key: 'actionPoints', label: 'AP' },
  { key: 'taskScore', label: 'Score' },
];

// Color mapping for preset buttons
const PRESET_COLOR_MAP: Record<string, { active: string; inactive: string }> = {
  blue: { active: 'bg-blue-600 text-white', inactive: 'bg-[var(--background)] text-[var(--muted)] hover:text-white' },
  red: { active: 'bg-red-600 text-white', inactive: 'bg-[var(--background)] text-[var(--muted)] hover:text-white' },
  green: { active: 'bg-green-600 text-white', inactive: 'bg-[var(--background)] text-[var(--muted)] hover:text-white' },
  yellow: { active: 'bg-yellow-600 text-white', inactive: 'bg-[var(--background)] text-[var(--muted)] hover:text-white' },
  purple: { active: 'bg-purple-600 text-white', inactive: 'bg-[var(--background)] text-[var(--muted)] hover:text-white' },
  orange: { active: 'bg-orange-600 text-white', inactive: 'bg-[var(--background)] text-[var(--muted)] hover:text-white' },
  pink: { active: 'bg-pink-600 text-white', inactive: 'bg-[var(--background)] text-[var(--muted)] hover:text-white' },
  gray: { active: 'bg-gray-600 text-white', inactive: 'bg-[var(--background)] text-[var(--muted)] hover:text-white' },
};

const SUGGEST_SETTINGS = 'suggest.settings';

/** Monday-first, matching the calendar. */
const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export default function PlanPage() {
  const tasks = useTasks();
  const domains = useDomains();
  const filterPresets = useVisibleFilterPresets();
  const events = useEvents();
  const habits = useHabits();
  const projects = useProjects();

  const [mainView, setMainView] = useState<MainView>('planning');
  const [triageTab, setTriageTab] = useState<TriageTab>('needsDetails');
  // Deep links from Today and from notifications: /plan?view=triage&tab=overdue
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const view = params.get('view');
    const tab = params.get('tab');
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (view === 'triage' || view === 'planning' || view === 'matrix') setMainView(view);
    if (tab && ['needsDetails', 'blocked', 'missed', 'overdue', 'archived'].includes(tab)) setTriageTab(tab as TriageTab);
  }, []);
  const energy = useEnergySettings();
  const { showToast } = useToast();
  // "Plan for…" - the touch-friendly alternative to dragging.
  const [planTarget, setPlanTarget] = useState<PlanTarget | null>(null);
  // Daily and named-day tasks are planned one occurrence at a time, so
  // their sheet is for the occurrence in hand rather than the whole task -
  // which is also where a missed one can be skipped.
  const setPlanTask = (task: Task | null) => {
    if (!task) { setPlanTarget(null); return; }
    const lapsing = recurrenceKind(task) === 'lapsing';
    if ((lapsing || isNamedDays(task)) && task.status !== 'Done') {
      const due = liveOccurrenceDue(task) ?? getTodayString();
      const windowStart = lapsing ? occurrenceWindowStart(task, due) : getTodayString();
      setPlanTarget({ task, occurrence: { due, windowStart, plannedDate: task.plannedDate, skipped: false } });
      return;
    }
    setPlanTarget({ task });
  };
  const planOcc = (occ: Occurrence) => setPlanTarget({
    task: occ.task,
    occurrence: { due: occ.due, windowStart: occ.windowStart, plannedDate: occ.plannedDate, skipped: occ.skipped },
  });
  const [unscheduledOpen, setUnscheduledOpen] = useState(true);
  const [showPastDays, setShowPastDays] = useState(false);
  const [calendarView, setCalendarView] = useState<CalendarView>('week');
  const [dateOffset, setDateOffset] = useState(0);
  const [isTaskModalOpen, setIsTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);

  // Event modal state
  const [isEventModalOpen, setIsEventModalOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<Event | null>(null);
  const [selectedEventDate, setSelectedEventDate] = useState<Date | null>(null);

  // Suggest state
  const [suggestNextSkipIds, setSuggestNextSkipIds] = useState<Set<string>>(new Set());
  const [suggestNextDismissed, setSuggestNextDismissed] = useState(false);
  const [suggestedAssignments, setSuggestedAssignments] = useState<Map<string, string>>(new Map());
  const [pinnedTaskIds, setPinnedTaskIds] = useState<Set<string>>(new Set());
  const [suggestRemovedPlacements, setSuggestRemovedPlacements] = useState<Set<string>>(new Set()); // "taskId:dateStr"
  const [suggestSettingsOpen, setSuggestSettingsOpen] = useState(false);
  // Kept against the profile on the server, not in localStorage. Your daily
  // AP budget is a fact about you, not about the browser you happened to open
  // - stored locally it did not follow you to your phone and was in no backup.
  const [suggestControls, setSuggestControls] = useState<SuggestControls>(() => {
    try {
      const stored = getPreference(SUGGEST_SETTINGS);
      if (stored) return { ...DEFAULT_SUGGEST_CONTROLS, ...JSON.parse(stored) };
    } catch {}
    return DEFAULT_SUGGEST_CONTROLS;
  });
  // The store hydrates after first render, so pick the saved value up once it
  // arrives; without this the slider silently snaps back to the default.
  // Adjusted during render rather than in an effect - React re-runs this
  // component before committing, so there is no flash of the stale value and
  // no cascading second render.
  const storedSuggest = useLiveQuery(() => getPreference(SUGGEST_SETTINGS), []);
  const [seenSuggest, setSeenSuggest] = useState<string | undefined>(undefined);
  if (storedSuggest !== seenSuggest) {
    setSeenSuggest(storedSuggest);
    if (storedSuggest) {
      try {
        setSuggestControls({ ...DEFAULT_SUGGEST_CONTROLS, ...JSON.parse(storedSuggest) });
      } catch {}
    }
  }
  const updateSuggestControls = useCallback((c: SuggestControls) => {
    setSuggestControls(c);
    void savePreference(SUGGEST_SETTINGS, JSON.stringify(c));
  }, []);

  // Planning view state
  const [sortLevels, setSortLevels] = usePersistedSortLevels('plan-sort-levels', [{ field: 'taskScore', direction: 'desc' }]);
  const [filterValues, setFilterValues] = usePersistedFilters('plan-filters', { priority: [], urgency: [], domain: [], recurrence: [], actionPoints: [], dueDate: [], project: [] });
  // Build filters with dynamic domain options
  const planFilters = useMemo<FilterDef[]>(() => [
    ...PLAN_FILTERS,
    {
      key: 'domain', label: 'Domain',
      options: [
        { value: 'all', label: 'All Domains' },
        ...domains.map(d => ({ value: d.id, label: `${d.icon || '📁'} ${d.name}` })),
      ],
    },
    {
      key: 'project', label: 'Project',
      options: [
        { value: 'all', label: 'All Projects' },
        { value: 'none', label: 'No Project' },
        ...projects.filter(p => p.status === 'Active').map(p => ({ value: p.id, label: `${p.icon || '📦'} ${p.name}` })),
      ],
    },
  ], [domains, projects]);

  // Comparators for sorting
  const comparators: Record<string, (a: Task, b: Task) => number> = useMemo(() => ({
    taskName: (a, b) => a.taskName.localeCompare(b.taskName),
    taskPriority: (a, b) => levelRank(a.taskPriority) - levelRank(b.taskPriority),
    urgency: (a, b) => levelRank(a.urgency) - levelRank(b.urgency),
    dueDate: (a, b) => (a.dueDate || 'z').localeCompare(b.dueDate || 'z'),
    domain: (a, b) => (a.domain?.name || '').localeCompare(b.domain?.name || ''),
    actionPoints: (a, b) => (parseInt(a.actionPoints || '0') || 0) - (parseInt(b.actionPoints || '0') || 0),
    taskScore: (a, b) => a.taskScore - b.taskScore,
  }), []);

  // Calculate current date range based on view
  const { currentStart, calendarDays, dateRangeLabel } = useMemo(() => {
    const today = startOfDay(new Date());

    if (calendarView === 'day') {
      const current = addDays(today, dateOffset);
      return {
        currentStart: current,
        calendarDays: [current],
        dateRangeLabel: format(current, 'EEEE, MMMM d, yyyy'),
      };
    }

    if (calendarView === 'month') {
      const monthStart = startOfMonth(addMonths(today, dateOffset));
      const monthEnd = endOfMonth(monthStart);
      const startDayOfWeek = getDay(monthStart);
      // Adjust for Monday start (0 = Monday in our case)
      const adjustedStart = startDayOfWeek === 0 ? 6 : startDayOfWeek - 1;

      // Create array of days including padding for the calendar grid
      const days: Date[] = [];
      // Add days from previous month to fill the first week
      for (let i = adjustedStart - 1; i >= 0; i--) {
        days.push(addDays(monthStart, -i - 1));
      }
      // Add all days of the month
      let current = monthStart;
      while (current <= monthEnd) {
        days.push(current);
        current = addDays(current, 1);
      }
      // Add days to complete the last week (up to 42 total for 6 weeks)
      while (days.length < 42) {
        days.push(addDays(monthEnd, days.length - adjustedStart - (monthEnd.getDate() - 1)));
      }

      return {
        currentStart: monthStart,
        calendarDays: days,
        dateRangeLabel: format(monthStart, 'MMMM yyyy'),
      };
    }

    // Week view (default)
    const weekStart = startOfWeek(addWeeks(today, dateOffset), { weekStartsOn: 1 });
    return {
      currentStart: weekStart,
      calendarDays: Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
      dateRangeLabel: `${format(weekStart, 'MMM d')} - ${format(addDays(weekStart, 6), 'MMM d, yyyy')}`,
    };
  }, [calendarView, dateOffset]);

  // Triage tasks (and missed events)
  const triageTasks = useMemo(() => {
    const today = startOfDay(new Date());
    const todayStr = format(today, 'yyyy-MM-dd');
    const activeTasks = tasks.filter(t => t.status !== 'Done' && t.status !== 'Archived');
    return {
      needsDetails: tasks.filter(t => t.status === 'Needs Details'),
      blocked: tasks.filter(t => t.status === 'Blocked'),
      missed: activeTasks.filter(t => isMissedPlan(t, todayStr)),
      missedEvents: events.filter(e => {
        if (e.date >= todayStr) return false;
        // Event is missed if lastCompleted doesn't match its date
        return e.lastCompleted !== e.date;
      }),
      overdue: activeTasks.filter(t => {
        if (!t.dueDate) return false;
        return isBefore(startOfDay(new Date(t.dueDate + 'T00:00:00')), today);
      }),
      archived: tasks.filter(t => t.status === 'Archived'),
    };
  }, [tasks, events]);

  const todayStr = getTodayString();

  // Everything still open, whatever its status. The Unscheduled column and
  // the suggester want the narrower activeTasks below; the calendar wants
  // this, so that a planned task is drawn even while it needs details.
  const liveTasks = useMemo(
    () => tasks.filter(t => t.status !== 'Done' && t.status !== 'Archived'),
    [tasks],
  );

  // Active tasks (not done/archived/needs details/blocked)
  const activeTasks = useMemo(() => {
    return tasks.filter(t =>
      t.status !== 'Done' &&
      t.status !== 'Archived' &&
      t.status !== 'Needs Details' &&
      t.status !== 'Blocked'
    );
  }, [tasks]);

  // Shared filter logic for applying filterValues to a task list
  const applyFilters = useCallback((tasks: Task[]) => {
    let result = tasks;

    // Apply multi-select filters
    result = result.filter(t => matchesFilter(filterValues.priority || [], t.taskPriority));
    result = result.filter(t => matchesFilter(filterValues.urgency || [], t.urgency));
    result = result.filter(t => matchesFilter(filterValues.domain || [], t.domainId || ''));

    // Recurrence filter - special handling for 'recurring' option
    const recurrenceFilter = filterValues.recurrence || [];
    if (isFilterActive(recurrenceFilter)) {
      result = result.filter(t => {
        if (recurrenceFilter.includes('recurring')) {
          if (t.recurrence !== 'None') return true;
        }
        return recurrenceFilter.includes(t.recurrence);
      });
    }

    // Action points filter - special handling for ranges
    const apFilter = filterValues.actionPoints || [];
    if (isFilterActive(apFilter)) {
      result = result.filter(t => {
        const ap = parseInt(t.actionPoints || '0') || 0;
        for (const f of apFilter) {
          if (f === 'low' && ap >= 1 && ap <= 2) return true;
          if (f === 'med' && ap >= 3 && ap <= 4) return true;
          if (f === 'high' && ap >= 5) return true;
        }
        return false;
      });
    }

    // Due date filter
    const dueDateFilter = filterValues.dueDate || [];
    if (isFilterActive(dueDateFilter)) {
      const todayStr = format(startOfDay(new Date()), 'yyyy-MM-dd');
      result = result.filter(t => {
        for (const f of dueDateFilter) {
          if (f === 'overdue' && t.dueDate && t.dueDate < todayStr) return true;
          if (f === 'today' && t.dueDate === todayStr) return true;
          if (f === 'this-week' && t.dueDate && t.dueDate >= todayStr && t.dueDate <= format(addDays(startOfDay(new Date()), 7), 'yyyy-MM-dd')) return true;
          if (f === 'next-two-weeks' && t.dueDate && t.dueDate >= todayStr && t.dueDate <= format(addDays(startOfDay(new Date()), 14), 'yyyy-MM-dd')) return true;
          if (f === 'this-month' && t.dueDate && t.dueDate >= todayStr && t.dueDate <= format(addDays(startOfDay(new Date()), 30), 'yyyy-MM-dd')) return true;
          if (f === 'has-due-date' && t.dueDate) return true;
          if (f === 'no-due-date' && !t.dueDate) return true;
        }
        return false;
      });
    }

    // Project filter
    const projectFilter = filterValues.project || [];
    if (isFilterActive(projectFilter)) {
      result = result.filter(t => {
        for (const f of projectFilter) {
          if (f === 'none' && !t.projectId) return true;
          if (f === t.projectId) return true;
        }
        return false;
      });
    }

    return result;
  }, [filterValues]);

  // Filtered active tasks (used by matrix view)
  const filteredActiveTasks = useMemo(() => applyFilters(activeTasks), [activeTasks, applyFilters]);

  // Unscheduled tasks (with filters + sort applied)
  const unscheduledTasks = useMemo(() => {
    const result = applyFilters(activeTasks.filter(t => !t.plannedDate));
    return multiLevelSort(result, sortLevels, comparators);
  }, [activeTasks, applyFilters, sortLevels, comparators]);
  // Overdue work is pinned above the rest, most overdue first, whatever the
  // chosen sort - it is the one thing in this list that has already slipped.
  const { overdueUnscheduled, restUnscheduled } = useMemo(() => {
    const overdue = unscheduledTasks.filter(t => t.dueDate && t.dueDate < todayStr)
      .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!));
    return { overdueUnscheduled: overdue, restUnscheduled: unscheduledTasks.filter(t => !overdue.includes(t)) };
  }, [unscheduledTasks, todayStr]);

  // Missed plans: planned for a day that has passed. They keep their
  // plannedDate, so they are not "unscheduled" - but the only place the
  // calendar draws them is their old day, usually a week already scrolled
  // past. Pin them here so they can be dragged onto a new day.
  const missedPlans = useMemo(() => {
    const missed = applyFilters(activeTasks.filter(t => isMissedPlan(t, todayStr)))
      .sort((a, b) => a.plannedDate!.localeCompare(b.plannedDate!));
    return missed;
  }, [activeTasks, applyFilters, todayStr]);

  // Tasks by day for the calendar
  const tasksByDay = useMemo(() => {
    return calendarDays.map(day => {
      const dayStr = format(day, 'yyyy-MM-dd');
      // This board is for deciding what to do, so it shows commitments and
      // things that have gone past their date - not every future deadline.
      // An unplanned deadline still to come belongs in Unscheduled, waiting to
      // be placed; drawing it here would make the week look booked by work
      // nobody has scheduled. Finished tasks are not decisions either. (The
      // Week view, which is a record rather than a plan, shows all of it.)
      return {
        date: day,
        tasks: tasksForDay(liveTasks, dayStr)
          .filter(({ kind }) => kind === 'planned' || dayStr < todayStr)
          .sort((a, b) => {
            if (a.kind !== b.kind) return a.kind === 'planned' ? -1 : 1;
            return levelRank(a.task.taskPriority) - levelRank(b.task.taskPriority);
          })
      };
    });
  }, [liveTasks, calendarDays, todayStr]);

  // Events by day for the calendar
  const eventsByDay = useMemo(() => {
    return calendarDays.map(day => {
      const dayStr = format(day, 'yyyy-MM-dd');
      return {
        date: day,
        events: events.filter(e => e.date === dayStr),
      };
    });
  }, [events, calendarDays]);

  // Stats
  // A task both planned and due on a past day is missed *and* overdue; count
  // it once, or the badge claims more needs attention than does.
  const stats = useMemo(() => {
    const ids = new Set([
      ...triageTasks.needsDetails, ...triageTasks.blocked, ...triageTasks.missed, ...triageTasks.overdue,
    ].map(t => t.id));
    return {
      needsAttention: ids.size + triageTasks.missedEvents.length,
      unscheduled: unscheduledTasks.length,
    };
  }, [triageTasks, unscheduledTasks]);

  // What Triage holds that should not wait for you to go looking.
  const attention = useMemo(() => ({
    overdue: triageTasks.overdue.filter(t => t.status !== 'Blocked').length,
    missed: triageTasks.missed.length,
    pressing: tasks.filter(t => isPressingBlocked(t, todayStr)).length,
    followUps: tasks.filter(t => t.status === 'Blocked' && !!t.followUpDate && t.followUpDate <= todayStr).length,
    stranded: tasks.filter(t => isStrandedBlocked(t)).length,
    needsDetails: triageTasks.needsDetails.length,
    nagging: tasks.filter(t => needsTriageNag(t, todayStr)).length,
  }), [triageTasks, tasks, todayStr]);
  const openTriage = (tab: TriageTab) => { setMainView('triage'); setTriageTab(tab); };

  // Suggest Next Task: compute ranked list
  const suggestNextRanked = useMemo(() => {
    const todayStr = toDateString(new Date());
    const scheduledToday = activeTasks.filter(t => t.plannedDate === todayStr);
    const eventsToday = events.filter(e => e.date === todayStr);
    return suggestNextTask(activeTasks, scheduledToday, eventsToday, suggestControls, suggestNextSkipIds);
  }, [activeTasks, events, suggestControls, suggestNextSkipIds]);

  // Suggest Week: compute week days info for current week
  // Which days the suggester is allowed to plan into. Defaults to the rest of
  // the week from today: asking it to fill Monday on a Thursday is not a plan.
  // The suggester plans the week on screen, as long as that is this week or
  // next: Sunday planning is for the week ahead.
  const suggestWeek = calendarView === 'week' && (dateOffset === 0 || dateOffset === 1) ? dateOffset : null;
  const weekStartDate = useMemo(
    () => addWeeks(startOfWeek(startOfDay(new Date()), { weekStartsOn: 1 }), suggestWeek ?? 0),
    [suggestWeek],
  );
  const todayIndex = useMemo(
    () => Math.max(0, differenceInCalendarDays(startOfDay(new Date()), weekStartDate)),
    [weekStartDate],
  );
  // Remembered per week: this week defaults to the rest of it, next week to all of it.
  const [rangeByWeek, setRangeByWeek] = useState<Record<number, { from: number; to: number }>>({});
  const suggestRange = useMemo(
    () => rangeByWeek[suggestWeek ?? 0] ?? { from: Math.min(todayIndex, 6), to: 6 },
    [rangeByWeek, suggestWeek, todayIndex],
  );
  const setSuggestRange = (update: (r: { from: number; to: number }) => { from: number; to: number }) =>
    setRangeByWeek(prev => ({ ...prev, [suggestWeek ?? 0]: update(suggestRange) }));

  // Recurring tasks: every later occurrence of each, by the day it sits on,
  // for the days on screen. Unplanned ones are drawn faintly and cost
  // nothing; planned ones count against their day like any task.
  const ghostsByDay = useMemo(() => {
    const map = new Map<string, Occurrence[]>();
    if (!calendarDays.length) return map;
    const from = toDateString(calendarDays[0]);
    const to = toDateString(calendarDays[calendarDays.length - 1]);
    for (const task of tasks) {
      if (task.recurrence === 'None') continue;
      for (const occ of upcomingOccurrences(task, to, todayStr)) {
        if (occ.date < from || occ.date > to || occ.date < todayStr) continue;
        map.set(occ.date, [...(map.get(occ.date) ?? []), occ]);
      }
    }
    return map;
  }, [tasks, calendarDays, todayStr]);

  const suggestWeekDays = useMemo((): WeekDayInfo[] => {
    const from = Math.min(suggestRange.from, suggestRange.to);
    const to = Math.max(suggestRange.from, suggestRange.to);
    const span = to - from + 1;
    const start = addDays(weekStartDate, from);
    // Habits are reserved, not placed: they are a floor under the days rather
    // than work to schedule, and ignoring them is what let the planner offer
    // a whole budget on a day that already had a gym session in it.
    const habitAPByDay = habitLoadByDay(habits, span, start);
    const rangeFrom = toDateString(start);
    const rangeTo = toDateString(addDays(weekStartDate, to));
    // Only occurrences someone has planned take effort from their day.
    const recurringAP = new Map<string, number>();
    for (const task of tasks) {
      if (task.recurrence === 'None') continue;
      for (const occ of upcomingOccurrences(task, rangeTo, todayStr)) {
        if (!occ.plannedDate || occ.skipped || occ.plannedDate < rangeFrom || occ.plannedDate > rangeTo) continue;
        recurringAP.set(occ.plannedDate, (recurringAP.get(occ.plannedDate) ?? 0) + (parseInt(task.actionPoints || '0') || suggestControls.defaultAP));
      }
    }

    return Array.from({ length: span }, (_, offset) => {
      const date = addDays(weekStartDate, from + offset);
      const dateStr = toDateString(date);
      return {
        date,
        dateStr,
        existingTasks: activeTasks.filter(t => t.plannedDate === dateStr),
        events: events.filter(e => e.date === dateStr),
        habitAP: habitAPByDay[offset] ?? 0,
        recurringAP: recurringAP.get(dateStr) ?? 0,
        capacity: energy.budgetFor(dateStr),
      };
    });
  }, [activeTasks, tasks, events, habits, weekStartDate, suggestRange, energy, suggestControls.defaultAP, todayStr]);

  // Get task AP helper for display
  const getDisplayAP = useCallback((task: Task) => {
    return parseInt(task.actionPoints || '0') || suggestControls.defaultAP;
  }, [suggestControls.defaultAP]);

  // Handlers
  const handleEditTask = (task: Task) => {
    setEditingTask(task);
    setSelectedDate(null);
    setIsTaskModalOpen(true);
  };

  const handleOpenCreateTask = (date?: Date) => {
    setEditingTask(null);
    setSelectedDate(date || null);
    setIsTaskModalOpen(true);
  };

  async function handleTaskSubmit(data: TaskFormData) {
    const taskData = selectedDate && !data.plannedDate
      ? { ...data, plannedDate: format(selectedDate, 'yyyy-MM-dd') }
      : data;

    if (editingTask) {
      await updateTaskData(editingTask.id, taskData);
    } else {
      await createTask(taskData);
    }
    setIsTaskModalOpen(false);
    setEditingTask(null);
    setSelectedDate(null);
  }

  async function handleDeleteTask() {
    if (!editingTask) return;
    try {
      await deleteTask(editingTask.id);
      setIsTaskModalOpen(false);
      setEditingTask(null);
      setSelectedDate(null);
      showToast('Task deleted', 'success');
    } catch { showToast('Failed to delete task', 'error'); }
  }

  async function handleMarkDone(taskId: string) {
    await markTaskDone(taskId);
  }

  // Drag and drop handlers
  const handleDragStart = (e: DragEvent, taskId: string) => {
    setDraggedTaskId(taskId);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e: DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };

  const handleDropOnDate = async (e: DragEvent, date: Date) => {
    e.preventDefault();
    if (!draggedTaskId) return;

    const plannedDate = format(date, 'yyyy-MM-dd');
    const { taskId, due } = occurrenceKey(draggedTaskId);
    setDraggedTaskId(null);
    const task = tasks.find(t => t.id === taskId);
    if (!due) {
      if (task && recurrenceKind(task) === 'lapsing' && task.status !== 'Done') {
        const due = liveOccurrenceDue(task);
        if (due && (plannedDate > due || plannedDate < occurrenceWindowStart(task, due))) {
          showToast(task.recurrence === 'Daily'
            ? 'A daily occurrence belongs to its own day — plan or skip it there.'
            : 'That is outside this one’s week — it can go any day up to its own day.', 'info');
          return;
        }
      }
      await updateTaskData(taskId, { plannedDate });
      return;
    }
    if (task && recurrenceKind(task) === 'lapsing' && (plannedDate > due || plannedDate < occurrenceWindowStart(task, due))) {
      showToast(task.recurrence === 'Daily'
        ? 'A daily occurrence belongs to its own day — plan or skip it there.'
        : 'That is outside this one’s week — it can go any day up to its own day.', 'info');
      return;
    }
    await planOccurrence(taskId, due, { plannedDate });
  };

  const handleDropOnUnscheduled = async (e: DragEvent) => {
    e.preventDefault();
    if (!draggedTaskId) return;

    const { taskId, due } = occurrenceKey(draggedTaskId);
    setDraggedTaskId(null);
    if (due) await planOccurrence(taskId, due, { plannedDate: null });
    else await updateTaskData(taskId, { plannedDate: null });
  };

  const handleDragEnd = () => {
    setDraggedTaskId(null);
  };

  // Helper to convert preset filter value (string or array) to array
  const presetToArray = (value: string | string[] | undefined): string[] => {
    if (Array.isArray(value)) return value;
    if (!value || value === 'all') return [];
    return [value];
  };

  // Helper to check if arrays match
  const arraysMatch = (a: string[] | undefined, b: string[]): boolean => {
    const aArr = a || [];
    if (aArr.length !== b.length) return false;
    return aArr.every(v => b.includes(v)) && b.every(v => aArr.includes(v));
  };

  // Check if a preset matches current filter values
  const isPresetActive = (preset: FilterPreset) => {
    const presetPriority = presetToArray(preset.filters.priority);
    const presetAP = presetToArray(preset.filters.actionPoints);
    const presetDomain = presetToArray(preset.filters.domain);
    const presetRecurrence = presetToArray(preset.filters.recurrence);
    const presetUrgency = presetToArray(preset.filters.urgency);
    const presetDueDate = presetToArray(preset.filters.dueDate);
    return (
      arraysMatch(filterValues.priority, presetPriority) &&
      arraysMatch(filterValues.actionPoints, presetAP) &&
      arraysMatch(filterValues.domain, presetDomain) &&
      arraysMatch(filterValues.recurrence, presetRecurrence) &&
      arraysMatch(filterValues.urgency, presetUrgency) &&
      arraysMatch(filterValues.dueDate, presetDueDate)
    );
  };

  // Apply a preset's filters (toggle off if already active)
  const applyPreset = (preset: FilterPreset) => {
    if (isPresetActive(preset)) {
      setFilterValues({ priority: [], actionPoints: [], domain: [], recurrence: [], urgency: [], dueDate: [] });
    } else {
      setFilterValues({
        priority: presetToArray(preset.filters.priority),
        actionPoints: presetToArray(preset.filters.actionPoints),
        domain: presetToArray(preset.filters.domain),
        recurrence: presetToArray(preset.filters.recurrence),
        urgency: presetToArray(preset.filters.urgency),
        dueDate: presetToArray(preset.filters.dueDate),
      });
    }
  };

  // Event handlers
  const handleOpenCreateEvent = (date?: Date) => {
    setEditingEvent(null);
    setSelectedEventDate(date || null);
    setIsEventModalOpen(true);
  };

  const handleEditEvent = (event: Event) => {
    setEditingEvent(event);
    setSelectedEventDate(null);
    setIsEventModalOpen(true);
  };

  async function handleEventSubmit(data: EventFormData) {
    const eventData = selectedEventDate && !data.date
      ? { ...data, date: format(selectedEventDate, 'yyyy-MM-dd') }
      : data;

    if (editingEvent) {
      await updateEventData(editingEvent.id, eventData);
    } else {
      await createEvent(eventData);
    }
    setIsEventModalOpen(false);
    setEditingEvent(null);
    setSelectedEventDate(null);
  }

  async function handleDeleteEvent(eventId: string) {
    await deleteEvent(eventId);
  }

  // Navigate to a specific day in the day view
  const navigateToDay = (date: Date) => {
    const today = startOfDay(new Date());
    const diffDays = differenceInCalendarDays(date, today);
    setCalendarView('day');
    setDateOffset(diffDays);
  };

  // Suggest handlers
  const handleGenerateWeekSchedule = () => {
    const pinned = new Map(Array.from(pinnedTaskIds).reduce<[string, string][]>((acc, id) => {
      const v = suggestedAssignments.get(id);
      if (v) acc.push([id, v]);
      return acc;
    }, []));
    const result = suggestWeekSchedule(activeTasks, suggestWeekDays, suggestControls, pinned, suggestRemovedPlacements);
    setSuggestedAssignments(result);
  };

  const handleRerunWeekSchedule = () => {
    const pinned = new Map<string, string>();
    for (const id of pinnedTaskIds) {
      const dateStr = suggestedAssignments.get(id);
      if (dateStr) pinned.set(id, dateStr);
    }
    const result = suggestWeekSchedule(activeTasks, suggestWeekDays, suggestControls, pinned, suggestRemovedPlacements);
    setSuggestedAssignments(result);
  };

  // Accept the whole proposal at once; pinning is for keeping some of it.
  // A suggestion is a task, or one occurrence of a repeating one ("id@due").
  const applySuggestion = async (key: string, dateStr: string) => {
    const { taskId, due } = occurrenceKey(key);
    if (due) await planOccurrence(taskId, due, { plannedDate: dateStr });
    else await updateTaskData(taskId, { plannedDate: dateStr });
  };

  const handleAcceptAllSuggestions = async () => {
    for (const [key, dateStr] of suggestedAssignments) {
      await applySuggestion(key, dateStr);
    }
    setSuggestedAssignments(new Map());
    setPinnedTaskIds(new Set());
    setSuggestRemovedPlacements(new Set());
  };

  const handleApplySuggestions = async () => {
    for (const key of pinnedTaskIds) {
      const dateStr = suggestedAssignments.get(key);
      if (dateStr) await applySuggestion(key, dateStr);
    }
    setSuggestedAssignments(new Map());
    setPinnedTaskIds(new Set());
    setSuggestRemovedPlacements(new Set());
  };

  const handleDiscardSuggestions = () => {
    setSuggestedAssignments(new Map());
    setPinnedTaskIds(new Set());
    setSuggestRemovedPlacements(new Set());
  };

  const handleTogglePin = (taskId: string) => {
    const next = new Set(pinnedTaskIds);
    if (next.has(taskId)) {
      next.delete(taskId);
    } else {
      next.add(taskId);
    }
    setPinnedTaskIds(next);
  };

  const handleRemoveSuggestion = (taskId: string) => {
    const dateStr = suggestedAssignments.get(taskId);
    if (dateStr) {
      setSuggestRemovedPlacements(prev => new Set([...prev, `${taskId}:${dateStr}`]));
    }
    const next = new Map(suggestedAssignments);
    next.delete(taskId);
    const nextPinned = new Set(pinnedTaskIds);
    nextPinned.delete(taskId);
    setSuggestedAssignments(next);
    setPinnedTaskIds(nextPinned);
  };

  // Render a draggable task card (for unscheduled list)
  const renderUnscheduledTask = (task: Task) => (
    <div
      key={task.id}
      draggable
      onDragStart={(e) => handleDragStart(e, task.id)}
      onDragEnd={handleDragEnd}
      className={`p-2 bg-[var(--card-bg)] rounded hover:bg-[var(--card-hover)] cursor-grab active:cursor-grabbing transition-colors ${
        draggedTaskId === task.id ? 'opacity-50' : ''
      }`}
      onClick={() => handleEditTask(task)}
    >
      <div className="flex items-start gap-2">
        <button
          onClick={(e) => { e.stopPropagation(); handleMarkDone(task.id); }}
          className="w-5 h-5 md:w-4 md:h-4 mt-0.5 rounded border border-[var(--muted)] hover:border-green-500 flex-shrink-0 flex items-center justify-center group"
          aria-label={`Mark "${task.taskName}" as done`}
        >
          <span className="opacity-0 group-hover:opacity-100 text-green-500 text-xs">✓</span>
        </button>
        <div className="flex-1 min-w-0">
          <div className="flex items-start gap-2">
            <p className="flex-1 min-w-0 text-white text-sm truncate">{task.taskName}</p>
            <button
              onClick={(e) => { e.stopPropagation(); setPlanTask(task); }}
              className="flex-shrink-0 -my-1 px-2 py-1 rounded text-xs text-blue-300 bg-blue-500/10 hover:bg-blue-500/20"
              aria-label={`Plan "${task.taskName}"`}
            >
              📅 Plan
            </button>
          </div>
          <div className="flex items-center gap-2 mt-1">
            <span className={`w-2 h-2 rounded-full ${getPriorityDotColor(task.taskPriority)}`}></span>
            {task.domain?.icon && <span className="text-xs">{task.domain.icon}</span>}
            {task.plannedDate && task.plannedDate < todayStr && (
              <span className="text-xs text-orange-400">Was {format(parseLocalDate(task.plannedDate), 'MMM d')}</span>
            )}
            {task.dueDate && (
              <span className={`text-xs ${getDueDateColor(task.dueDate)}`}>
                Due {format(parseLocalDate(task.dueDate), 'MMM d')}
              </span>
            )}
            {getDueSoonLabel(task.dueDate) && (
              <span className={`${getDueSoonLabel(task.dueDate)!.color} text-white text-[10px] px-1 py-0.5 rounded font-medium`}>
                {getDueSoonLabel(task.dueDate)!.label}
              </span>
            )}
            {!task.dueDate && cyclesMissed(task, todayStr) > 0 && (
              <span className="text-[10px] px-1 py-0.5 rounded bg-cyan-500/20 text-cyan-300" title="Recurring cycles gone by without it being done">
                ↻ {cyclesMissed(task, todayStr)} behind
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  // Render an event card in the calendar
  const renderCalendarEvent = (event: Event) => (
    <div
      key={event.id}
      className="bg-indigo-500/10 rounded p-1.5 border-l-2 border-indigo-500 hover:bg-indigo-500/20 cursor-pointer transition-colors"
      onClick={() => handleEditEvent(event)}
    >
      <div className="flex items-start gap-1.5">
        <span className="text-[10px] text-indigo-400 mt-0.5">🕐</span>
        <div className="flex-1 min-w-0">
          <p className="text-indigo-300 text-xs line-clamp-1">{event.eventName}</p>
          {event.time && (
            <span className="text-[10px] text-indigo-400/70">
              {new Date(`2000-01-01T${event.time}`).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}
            </span>
          )}
        </div>
      </div>
    </div>
  );

  // Render a detailed task card (for day view)
  const renderDetailedTask = (task: Task) => (
    <div
      key={task.id}
      draggable
      onDragStart={(e) => handleDragStart(e, task.id)}
      onDragEnd={handleDragEnd}
      className={`p-4 rounded-lg hover:bg-[var(--card-hover)] cursor-pointer transition-colors border-l-4 ${
        getTaskPriorityBorder(task.taskPriority)
      } ${draggedTaskId === task.id ? 'opacity-50' : ''}`}
      onClick={() => handleEditTask(task)}
    >
      <div className="flex items-start gap-3">
        <button
          onClick={(e) => { e.stopPropagation(); handleMarkDone(task.id); }}
          className="w-5 h-5 mt-0.5 rounded border-2 border-[var(--muted)] hover:border-green-500 flex-shrink-0 flex items-center justify-center group"
        >
          <span className="opacity-0 group-hover:opacity-100 text-green-500 text-sm">✓</span>
        </button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <h3 className="text-white font-medium">{task.taskName}</h3>
            <span className={`px-2 py-0.5 rounded text-xs ${getTaskPriorityColor(task.taskPriority)}`}>
              {levelLabel(task.taskPriority)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-sm text-[var(--muted)] mb-2">
            {task.domain && (
              <span className="flex items-center gap-1">
                {task.domain.icon || '📁'} {task.domain.name}
              </span>
            )}
            {task.dueDate && (
              <span className={getDueDateColor(task.dueDate)}>
                Due {format(parseLocalDate(task.dueDate), 'MMM d')}
              </span>
            )}
            {task.actionPoints && (
              <span>AP: {task.actionPoints}</span>
            )}
            {task.recurrence !== 'None' && (
              <span className="text-purple-400">{task.recurrence}</span>
            )}
          </div>

          {task.notes && (
            <p className="text-sm text-[var(--muted)] line-clamp-2 mt-2 pl-0 border-l-0">
              {task.notes}
            </p>
          )}
        </div>
      </div>
    </div>
  );

  // Render a task in the calendar
  const renderCalendarTask = (task: Task, kind: 'planned' | 'due' | 'done' = 'planned') => (
    <div
      key={task.id}
      draggable
      onDragStart={(e) => handleDragStart(e, task.id)}
      onDragEnd={handleDragEnd}
      // Dashed amber marks a deadline that has not been planned onto a day;
      // dragging it onto one turns it into a commitment and a solid card.
      className={`rounded p-1.5 group hover:bg-[var(--card-hover)] cursor-grab active:cursor-grabbing transition-colors ${
        kind === 'due' ? 'bg-transparent border border-dashed border-amber-500/50' : 'bg-[var(--background)]'
      } ${draggedTaskId === task.id ? 'opacity-50' : ''}`}
      onClick={() => handleEditTask(task)}
    >
      <div className="flex items-start gap-1.5">
        <button
          onClick={(e) => { e.stopPropagation(); handleMarkDone(task.id); }}
          className="w-5 h-5 md:w-3 md:h-3 mt-0.5 rounded-full border border-[var(--muted)] hover:border-green-500 flex items-center justify-center flex-shrink-0"
          aria-label={`Mark "${task.taskName}" as done`}
        >
          <span className="opacity-0 group-hover:opacity-100 text-green-500 text-[10px] md:text-[8px]">✓</span>
        </button>
        <div className="flex-1 min-w-0">
          <p className="text-white text-sm md:text-xs line-clamp-2">{task.taskName}</p>
          <div className="flex items-center gap-1 mt-0.5">
            <span className={`w-1.5 h-1.5 rounded-full ${getPriorityDotColor(task.taskPriority)}`}></span>
            {kind === 'due' && (
              <span className="text-[9px] px-1 rounded bg-amber-500/20 text-amber-400">due</span>
            )}
            {task.domain?.icon && <span className="text-[10px]">{task.domain.icon}</span>}
          </div>
        </div>
        <button
          onClick={(e) => { e.stopPropagation(); setPlanTask(task); }}
          className="opacity-0 group-hover:opacity-100 flex-shrink-0 text-xs md:text-[10px] px-1 rounded text-[var(--muted)] hover:text-blue-300"
          aria-label={`Move "${task.taskName}" to another day`}
          title="Move to another day"
        >
          📅
        </button>
      </div>
    </div>
  );

  return (
    <div>
      {/* Page Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-white mb-1">Plan</h1>
          <p className="text-[var(--muted)]">Triage and schedule your tasks</p>
        </div>
        <button
          onClick={() => handleOpenCreateTask()}
          className="hidden sm:block px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded"
        >
          + New Task
        </button>
      </div>

      {/* Attention bar: what Triage holds that should not wait to be found */}
      {(attention.overdue + attention.missed + attention.pressing + attention.followUps + attention.nagging + attention.stranded) > 0 && (
        <div className="flex flex-wrap items-center gap-2 mb-4">
          {attention.overdue > 0 && (
            <button onClick={() => openTriage('overdue')} className="px-2.5 py-1 rounded-full text-xs bg-red-500/15 text-red-300 hover:bg-red-500/25">
              {attention.overdue} overdue
            </button>
          )}
          {attention.pressing > 0 && (
            <button onClick={() => openTriage('blocked')} className="px-2.5 py-1 rounded-full text-xs bg-red-500/15 text-red-300 hover:bg-red-500/25">
              ⛔ {attention.pressing} blocked & pressing
            </button>
          )}
          {attention.missed > 0 && (
            <button onClick={() => openTriage('missed')} className="px-2.5 py-1 rounded-full text-xs bg-orange-500/15 text-orange-300 hover:bg-orange-500/25">
              {attention.missed} missed {attention.missed === 1 ? 'plan' : 'plans'}
            </button>
          )}
          {attention.stranded > 0 && (
            <button onClick={() => openTriage('blocked')} className="px-2.5 py-1 rounded-full text-xs bg-yellow-500/15 text-yellow-300 hover:bg-yellow-500/25">
              {attention.stranded} blocked with nothing to chase
            </button>
          )}
          {attention.followUps > 0 && (
            <button onClick={() => openTriage('blocked')} className="px-2.5 py-1 rounded-full text-xs bg-yellow-500/15 text-yellow-300 hover:bg-yellow-500/25">
              {attention.followUps} to follow up
            </button>
          )}
          {attention.nagging > 0 && (
            <button onClick={() => openTriage('needsDetails')} className="px-2.5 py-1 rounded-full text-xs bg-yellow-500/15 text-yellow-300 hover:bg-yellow-500/25">
              📥 {attention.nagging} waited a weekend for details
            </button>
          )}
        </div>
      )}

      {/* Main View Tabs */}
      <div className="flex items-center gap-4 mb-6">
        <div className="flex items-center gap-2">
          {[
            { key: 'triage' as const, label: 'Triage', count: stats.needsAttention },
            { key: 'planning' as const, label: 'Planning', count: stats.unscheduled },
            { key: 'matrix' as const, label: 'Matrix', count: 0 },
          ].map(tab => (
            <button
              key={tab.key}
              onClick={() => setMainView(tab.key)}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                mainView === tab.key
                  ? 'bg-blue-600 text-white'
                  : 'bg-[var(--card-bg)] text-[var(--muted)] hover:text-white'
              }`}
            >
              {tab.label}
              {tab.count > 0 && (
                <span className={`ml-2 px-1.5 py-0.5 rounded text-xs ${
                  mainView === tab.key ? 'bg-blue-500' : 'bg-[var(--border-color)]'
                }`}>
                  {tab.count}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Triage View */}
      {mainView === 'triage' && (
        <div>
          {/* Triage Tabs */}
          <div className="flex flex-wrap items-center gap-2 mb-4">
            {[
              { key: 'needsDetails' as const, label: 'Needs Details', count: triageTasks.needsDetails.length, color: 'bg-yellow-600' },
              { key: 'blocked' as const, label: 'Blocked', count: triageTasks.blocked.length, color: 'bg-yellow-600' },
              { key: 'missed' as const, label: 'Missed', count: triageTasks.missed.length + triageTasks.missedEvents.length, color: 'bg-orange-600' },
              { key: 'overdue' as const, label: 'Overdue', count: triageTasks.overdue.length, color: 'bg-red-600' },
              { key: 'archived' as const, label: 'Archived', count: triageTasks.archived.length, color: 'bg-gray-600' },
            ].map(tab => (
              <button
                key={tab.key}
                onClick={() => setTriageTab(tab.key)}
                className={`px-3 py-1.5 rounded text-sm transition-colors ${
                  triageTab === tab.key
                    ? `${tab.color} text-white`
                    : 'bg-[var(--card-bg)] text-[var(--muted)] hover:text-white'
                }`}
              >
                {tab.label} <span className="opacity-75">({tab.count})</span>
              </button>
            ))}
          </div>

          {/* Triage List */}
          <div className="bg-[var(--card-bg)] rounded-lg">
            {triageTasks[triageTab].length === 0 && (triageTab !== 'missed' || triageTasks.missedEvents.length === 0) ? (
              <div className="p-8 text-center text-[var(--muted)]">
                {triageTab === 'needsDetails' && 'No tasks need details'}
                {triageTab === 'blocked' && 'No blocked tasks'}
                {triageTab === 'missed' && 'No missed items'}
                {triageTab === 'overdue' && 'No overdue tasks'}
                {triageTab === 'archived' && 'No archived tasks'}
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-color)]">
                {/* Missed events (only in missed tab) */}
                {triageTab === 'missed' && triageTasks.missedEvents.map(event => (
                  <div
                    key={event.id}
                    className="p-4 flex items-center justify-between hover:bg-[var(--card-hover)] cursor-pointer transition-colors border-l-4 border-indigo-500"
                    onClick={() => handleEditEvent(event)}
                  >
                    <div className="flex items-center gap-3">
                      <span className="text-indigo-400">🕐</span>
                      <span className="text-indigo-300">{event.eventName}</span>
                      {event.domain && (
                        <span className="text-xs text-[var(--muted)]">
                          {event.domain.icon} {event.domain.name}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-orange-400">
                        {format(new Date(event.date + 'T00:00:00'), 'MMM d')}
                      </span>
                      <span className="px-2 py-0.5 rounded text-xs bg-indigo-500/20 text-indigo-300">
                        Event
                      </span>
                    </div>
                  </div>
                ))}
                {/* Tasks */}
                {triageTasks[triageTab].map(task => (
                  <div
                    key={task.id}
                    className={`p-4 hover:bg-[var(--card-hover)] cursor-pointer transition-colors ${
                      triageTab === 'missed' ? 'border-l-4 border-orange-500' : ''
                    } ${triageTab === 'overdue' || (triageTab === 'blocked' && isPressingBlocked(task, todayStr)) ? 'border-l-4 border-red-500' : ''} ${
                      triageTab === 'archived' ? 'border-l-4 border-gray-500 opacity-75' : ''
                    }`}
                    onClick={() => handleEditTask(task)}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-y-1">
                      <div className="flex flex-wrap items-center gap-x-3 min-w-0">
                        <span className="text-white">{task.taskName}</span>
                        {task.domain && (
                          <span className="text-xs text-[var(--muted)]">
                            {task.domain.icon} {task.domain.name}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {triageTab === 'blocked' && isPressingBlocked(task, todayStr) && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 font-medium">PRESSING</span>
                        )}
                        {(task.slipCount ?? 0) > 0 && (
                          <span className="text-xs text-orange-400" title="Times this plan was missed and moved">↷ {task.slipCount}×</span>
                        )}
                        {triageTab === 'missed' && task.plannedDate && (
                          <span className="text-xs text-orange-400">
                            Planned {format(new Date(task.plannedDate + 'T00:00:00'), 'MMM d')}
                          </span>
                        )}
                        {triageTab === 'overdue' && task.dueDate && (
                          <span className="text-xs text-red-400">
                            Due {format(new Date(task.dueDate + 'T00:00:00'), 'MMM d')}
                          </span>
                        )}
                        {triageTab !== 'overdue' && task.dueDate && (
                          <span className={`text-xs ${getDueDateColor(task.dueDate)}`}>
                            Due {format(new Date(task.dueDate + 'T00:00:00'), 'MMM d')}
                          </span>
                        )}
                        <span className={`px-2 py-0.5 rounded text-xs ${getTaskPriorityColor(task.taskPriority)}`}>
                          {levelLabel(task.taskPriority)}
                        </span>
                      </div>
                    </div>
                    {triageTab === 'blocked' && task.blockedBy && task.blockedBy.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        <span className="text-xs text-[var(--muted)]">Blocked by:</span>
                        {task.blockedBy.map((entry, i) => (
                          <span key={i} className={`text-xs px-1.5 py-0.5 rounded ${entry.type === 'task' ? 'bg-yellow-500/15 text-yellow-300' : 'bg-orange-500/15 text-orange-300'}`}>
                            {entry.type === 'task'
                              ? tasks.find(t => t.id === entry.taskId)?.taskName || 'Unknown'
                              : entry.note}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Planning View */}
      {mainView === 'planning' && (
        <div className="flex flex-col lg:flex-row gap-4">
          {/* Left: Unscheduled Tasks */}
          <div className="w-full lg:w-72 lg:flex-shrink-0">
            <div className="bg-[var(--card-bg)] rounded-lg lg:sticky lg:top-20">
              <div className="p-3 border-b border-[var(--border-color)]">
                <button className="w-full flex items-center justify-between mb-2 text-left lg:pointer-events-none"
                        onClick={() => setUnscheduledOpen(o => !o)} aria-expanded={unscheduledOpen}>
                  <h3 className="text-sm font-medium text-white">Unscheduled</h3>
                  <span className="text-xs text-[var(--muted)]">
                    {unscheduledTasks.length} tasks
                    <span className="lg:hidden ml-2">{unscheduledOpen ? '▲' : '▼'}</span>
                  </span>
                </button>
                <div className="flex items-center gap-2 mb-2">
                  <FilterButton filters={planFilters} values={filterValues} onChange={setFilterValues} />
                  <SortButton columns={PLAN_COLUMNS} sortLevels={sortLevels} onChange={setSortLevels} />
                </div>
                {/* Filter Presets */}
                <div className="flex flex-wrap gap-1">
                  {filterPresets.map(preset => {
                    const colors = PRESET_COLOR_MAP[preset.color] || PRESET_COLOR_MAP.blue;
                    const isActive = isPresetActive(preset);
                    return (
                      <button
                        key={preset.id}
                        onClick={() => applyPreset(preset)}
                        className={`px-2 py-1 rounded text-xs transition-colors ${
                          isActive ? colors.active : colors.inactive
                        }`}
                      >
                        {preset.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Suggest Next Task */}
              {!suggestNextDismissed && suggestNextRanked.length > 0 && (
                <div className="p-2 border-b border-[var(--border-color)]">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs text-yellow-400 font-medium flex items-center gap-1">
                      &#x1f4a1; Suggested
                      <span className="relative group/info">
                        <span className="text-[var(--muted)] hover:text-yellow-400 cursor-help text-[10px]">&#x24D8;</span>
                        <span className="absolute left-0 bottom-full mb-1 w-52 p-2 bg-[#252525] border border-[var(--border-color)] rounded-lg text-xs text-[var(--muted)] leading-relaxed shadow-xl opacity-0 pointer-events-none group-hover/info:opacity-100 group-hover/info:pointer-events-auto transition-opacity z-50">
                          Ranks unscheduled tasks by combining task score, deadline urgency, domain balance, and AP fit. Adjust weights via the &#x2699; button on the week view.
                        </span>
                      </span>
                    </span>
                    <button
                      onClick={() => setSuggestNextDismissed(true)}
                      className="text-[10px] text-[var(--muted)] hover:text-white"
                    >
                      Hide
                    </button>
                  </div>
                  <div
                    draggable
                    onDragStart={(e) => handleDragStart(e, suggestNextRanked[0].id)}
                    onDragEnd={handleDragEnd}
                    className={`p-2 rounded border-2 border-yellow-500/50 bg-yellow-500/5 hover:bg-yellow-500/10 cursor-grab active:cursor-grabbing transition-colors ${
                      draggedTaskId === suggestNextRanked[0].id ? 'opacity-50' : ''
                    }`}
                    onClick={() => handleEditTask(suggestNextRanked[0])}
                    title="Drag onto a day, or use the buttons below"
                  >
                    <p className="text-white text-sm truncate">{suggestNextRanked[0].taskName}</p>
                    <div className="flex items-center gap-2 mt-1">
                      <span className={`w-2 h-2 rounded-full ${getPriorityDotColor(suggestNextRanked[0].taskPriority)}`}></span>
                      {suggestNextRanked[0].domain?.icon && <span className="text-xs">{suggestNextRanked[0].domain.icon}</span>}
                      {suggestNextRanked[0].dueDate && (
                        <span className={`text-xs ${getDueDateColor(suggestNextRanked[0].dueDate)}`}>
                          Due {format(parseLocalDate(suggestNextRanked[0].dueDate), 'MMM d')}
                        </span>
                      )}
                      <span className="text-[10px] text-[var(--muted)]">AP:{getDisplayAP(suggestNextRanked[0])}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 mt-1.5">
                    <button
                      onClick={() => updateTaskData(suggestNextRanked[0].id, { plannedDate: todayStr })}
                      className="px-2 py-1 text-xs text-white bg-green-600 hover:bg-green-700 rounded transition-colors"
                    >
                      Plan today
                    </button>
                    <button
                      onClick={() => setPlanTask(suggestNextRanked[0])}
                      className="px-2 py-1 text-xs text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 rounded transition-colors"
                    >
                      📅 Plan…
                    </button>
                    <button
                      onClick={() => setSuggestNextSkipIds(prev => new Set([...prev, suggestNextRanked[0].id]))}
                      className="px-2 py-1 text-xs text-[var(--muted)] hover:text-white bg-[var(--background)] hover:bg-[var(--card-hover)] rounded transition-colors"
                    >
                      Skip
                    </button>
                    {suggestNextSkipIds.size > 0 && (
                      <button
                        onClick={() => setSuggestNextSkipIds(new Set())}
                        className="px-2 py-1 text-xs text-[var(--muted)] hover:text-white hover:bg-[var(--card-hover)] rounded transition-colors"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
              )}

              {suggestNextDismissed && (
                <div className="px-2 py-1.5 border-b border-[var(--border-color)]">
                  <button
                    onClick={() => { setSuggestNextDismissed(false); setSuggestNextSkipIds(new Set()); }}
                    className="text-xs text-yellow-400/60 hover:text-yellow-400"
                  >
                    &#x1f4a1; Show suggestion
                  </button>
                </div>
              )}

              <div
                onDragOver={handleDragOver}
                onDrop={handleDropOnUnscheduled}
                className={`p-2 space-y-2 max-h-[50vh] lg:max-h-[calc(100vh-280px)] overflow-y-auto ${
                  draggedTaskId ? 'bg-gray-500/10' : ''
                } ${unscheduledOpen ? '' : 'hidden lg:block'}`}
              >
                {unscheduledTasks.length === 0 && missedPlans.length === 0 ? (
                  <div className="p-4 text-center text-[var(--muted)] text-sm">
                    {draggedTaskId ? 'Drop here to unschedule' : 'All tasks scheduled!'}
                  </div>
                ) : (
                  <>
                    {missedPlans.length > 0 && (
                      <div className="rounded border border-orange-500/40 bg-orange-500/5 p-1.5 space-y-1.5">
                        <p className="text-[11px] font-medium text-orange-300 px-0.5">Missed plans — {missedPlans.length}</p>
                        {missedPlans.map(task => renderUnscheduledTask(task))}
                      </div>
                    )}
                    {overdueUnscheduled.length > 0 && (
                      <div className="rounded border border-red-500/40 bg-red-500/5 p-1.5 space-y-1.5">
                        <p className="text-[11px] font-medium text-red-300 px-0.5">Overdue — {overdueUnscheduled.length}</p>
                        {overdueUnscheduled.map(task => renderUnscheduledTask(task))}
                      </div>
                    )}
                    {restUnscheduled.map(task => renderUnscheduledTask(task))}
                  </>
                )}
              </div>
            </div>

          </div>

          {/* Right: Calendar */}
          <div className="flex-1 min-w-0">
            {/* Calendar Navigation */}
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => setDateOffset(prev => prev - 1)}
                  className="p-2 hover:bg-[var(--card-bg)] rounded text-[var(--muted)] hover:text-white"
                  aria-label="Previous"
                >
                  ←
                </button>
                <button
                  onClick={() => setDateOffset(0)}
                  className="px-3 py-1.5 bg-[var(--card-bg)] hover:bg-[var(--card-hover)] rounded text-sm text-white"
                >
                  Today
                </button>
                <button
                  onClick={() => setDateOffset(prev => prev + 1)}
                  className="p-2 hover:bg-[var(--card-bg)] rounded text-[var(--muted)] hover:text-white"
                  aria-label="Next"
                >
                  →
                </button>
                <span className="text-[var(--muted)] text-sm ml-2">{dateRangeLabel}</span>
              </div>

              {/* View Toggle */}
              <div className="flex items-center gap-1 bg-[var(--card-bg)] rounded-lg p-1 flex-shrink-0">
                {(['day', 'week', 'month'] as CalendarView[]).map(view => (
                  <button
                    key={view}
                    onClick={() => { setCalendarView(view); setDateOffset(0); }}
                    className={`px-3 py-1 rounded text-sm transition-colors ${
                      calendarView === view
                        ? 'bg-blue-600 text-white'
                        : 'text-[var(--muted)] hover:text-white'
                    }`}
                  >
                    {view.charAt(0).toUpperCase() + view.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            {calendarView === 'week' && suggestWeek === null && (
              <p className="text-xs text-[var(--muted)] mb-3">Suggest plans this week or next — go back to either to use it.</p>
            )}

            {/* Suggest Week Controls (this week or next, in week view) */}
            {calendarView === 'week' && suggestWeek !== null && (
              <div className="flex flex-wrap items-center gap-2 mb-3">
                <div className="flex items-center gap-2 mr-2">
                  <span className="text-xs text-[var(--muted)]">AP:</span>
                  <input
                    type="range"
                    min={1}
                    max={15}
                    value={suggestControls.dailyAPBudget}
                    onChange={(e) => updateSuggestControls({ ...suggestControls, dailyAPBudget: parseInt(e.target.value) })}
                    className="w-20 accent-blue-500"
                  />
                  <span className="text-xs text-white font-medium w-3">{suggestControls.dailyAPBudget}</span>
                </div>

                {/* Which days to plan into. Filling Monday on a Thursday is
                    not a plan, so this defaults to the rest of the week. */}
                <div className="flex items-center gap-1 mr-2">
                  <span className="text-xs text-[var(--muted)]">Plan</span>
                  <select
                    aria-label="Plan from"
                    value={suggestRange.from}
                    onChange={(e) => setSuggestRange((r) => {
                      const from = parseInt(e.target.value);
                      return { from, to: Math.max(from, r.to) };
                    })}
                    className="bg-[var(--background)] border border-[var(--border-color)] rounded px-1.5 py-1 text-xs text-white"
                  >
                    {DAY_LABELS.map((label, i) => <option key={i} value={i}>{label}</option>)}
                  </select>
                  <span className="text-xs text-[var(--muted)]">to</span>
                  <select
                    aria-label="Plan to"
                    value={suggestRange.to}
                    onChange={(e) => setSuggestRange((r) => {
                      const to = parseInt(e.target.value);
                      return { from: Math.min(r.from, to), to };
                    })}
                    className="bg-[var(--background)] border border-[var(--border-color)] rounded px-1.5 py-1 text-xs text-white"
                  >
                    {DAY_LABELS.map((label, i) => <option key={i} value={i}>{label}</option>)}
                  </select>
                </div>

                {/* Named ways of weighting the four factors. The raw sliders
                    stay in the settings panel for anyone who wants them. */}
                <select
                  aria-label="Planning style"
                  value={suggestControls.preset ?? 'balanced'}
                  onChange={(e) => updateSuggestControls(
                    applySuggestPreset(suggestControls, e.target.value as SuggestPreset))}
                  title={suggestControls.preset && suggestControls.preset !== 'custom'
                    ? SUGGEST_PRESETS[suggestControls.preset].description : 'Your own weighting'}
                  className="bg-[var(--background)] border border-[var(--border-color)] rounded px-2 py-1 text-xs text-white mr-2"
                >
                  {(Object.keys(SUGGEST_PRESETS) as Array<keyof typeof SUGGEST_PRESETS>).map((key) => (
                    <option key={key} value={key}>{SUGGEST_PRESETS[key].label}</option>
                  ))}
                  <option value="custom">Custom…</option>
                </select>

                {suggestedAssignments.size === 0 ? (
                  <button
                    onClick={handleGenerateWeekSchedule}
                    className="px-3 py-1 text-xs bg-green-600 hover:bg-green-700 text-white rounded transition-colors"
                  >
                    Suggest
                  </button>
                ) : (
                  <>
                    <button
                      onClick={handleRerunWeekSchedule}
                      className="px-2 py-1 text-xs bg-[var(--background)] hover:bg-[var(--card-hover)] text-[var(--muted)] hover:text-white border border-[var(--border-color)] rounded transition-colors"
                    >
                      Re-run
                    </button>
                    <button
                      onClick={handleAcceptAllSuggestions}
                      className="px-2 py-1 text-xs bg-green-600 hover:bg-green-700 text-white rounded transition-colors"
                      title="Plan every suggestion as shown"
                    >
                      Accept all
                    </button>
                    <button
                      onClick={handleApplySuggestions}
                      disabled={pinnedTaskIds.size === 0}
                      title="Plan only the ones you pinned"

                      className={`px-2 py-1 text-xs rounded transition-colors ${
                        pinnedTaskIds.size > 0
                          ? 'bg-green-600 hover:bg-green-700 text-white'
                          : 'bg-green-600/30 text-green-300/50 cursor-not-allowed'
                      }`}
                    >
                      Apply pinned
                    </button>
                    <button
                      onClick={handleDiscardSuggestions}
                      className="px-2 py-1 text-xs text-red-400 hover:text-red-300 hover:bg-red-500/10 rounded transition-colors"
                    >
                      Discard
                    </button>
                    <span className="text-xs text-[var(--muted)]">
                      {suggestedAssignments.size} placed
                      {pinnedTaskIds.size > 0 && <> &middot; {pinnedTaskIds.size} pinned</>}
                    </span>
                  </>
                )}

                <button
                  onClick={() => setSuggestSettingsOpen(true)}
                  className="px-2 py-1 text-xs text-[var(--muted)] hover:text-white bg-[var(--background)] hover:bg-[var(--card-hover)] border border-[var(--border-color)] rounded transition-colors ml-auto"
                >
                  &#x2699;
                </button>
              </div>
            )}

            {/* Day View - Detailed Task List */}
            {calendarView === 'day' && (
              <div
                onDragOver={handleDragOver}
                onDrop={(e) => handleDropOnDate(e, calendarDays[0])}
                className={`${draggedTaskId ? 'ring-2 ring-blue-500/30 rounded-lg' : ''}`}
              >
                {/* Day Header */}
                <div className={`p-4 rounded-lg mb-4 ${isToday(calendarDays[0]) ? 'bg-blue-600' : 'bg-[var(--card-bg)]'}`}>
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-2xl font-bold text-white">
                        {format(calendarDays[0], 'EEEE')}
                      </p>
                      <p className={`text-sm ${isToday(calendarDays[0]) ? 'text-blue-200' : 'text-[var(--muted)]'}`}>
                        {format(calendarDays[0], 'MMMM d, yyyy')}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-3xl font-bold text-white">{tasksByDay[0]?.tasks.length || 0}</p>
                      <p className={`text-sm ${isToday(calendarDays[0]) ? 'text-blue-200' : 'text-[var(--muted)]'}`}>
                        tasks scheduled
                      </p>
                    </div>
                  </div>
                </div>

                {/* Events for this day */}
                {eventsByDay[0]?.events.length > 0 && (
                  <div className="space-y-3 mb-3">
                    {eventsByDay[0].events.map(event => (
                      <div
                        key={event.id}
                        className="p-4 rounded-lg hover:bg-indigo-500/15 cursor-pointer transition-colors border-l-4 border-indigo-500 bg-indigo-500/5"
                        onClick={() => handleEditEvent(event)}
                      >
                        <div className="flex items-center gap-3">
                          <span className="text-indigo-400">🕐</span>
                          <div className="flex-1">
                            <h3 className="text-indigo-300 font-medium">{event.eventName}</h3>
                            <div className="flex items-center gap-3 text-sm text-[var(--muted)] mt-1">
                              {event.time && (
                                <span>{new Date(`2000-01-01T${event.time}`).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}</span>
                              )}
                              {event.duration && <span>{event.duration}min</span>}
                              {event.domain && <span>{event.domain.icon || '📁'} {event.domain.name}</span>}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Tasks List */}
                <div className="space-y-3">
                  {tasksByDay[0]?.tasks.length === 0 ? (
                    <div className="p-12 text-center bg-[var(--card-bg)] rounded-lg">
                      <p className="text-[var(--muted)] text-lg mb-2">
                        {draggedTaskId ? 'Drop task here to schedule' : 'No tasks scheduled for this day'}
                      </p>
                      <p className="text-[var(--muted)] text-sm mb-4">
                        Drag tasks from the left panel or create a new one
                      </p>
                      <button
                        onClick={() => handleOpenCreateTask(calendarDays[0])}
                        className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded"
                      >
                        + Add Task
                      </button>
                    </div>
                  ) : (
                    <>
                      {tasksByDay[0]?.tasks.map(({ task }) => renderDetailedTask(task))}
                    </>
                  )}
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleOpenCreateTask(calendarDays[0])}
                      className="flex-1 p-3 text-[var(--muted)] hover:text-white bg-[var(--card-bg)] hover:bg-[var(--card-hover)] rounded-lg text-sm transition-colors"
                    >
                      + Add Task
                    </button>
                    <button
                      onClick={() => handleOpenCreateEvent(calendarDays[0])}
                      className="flex-1 p-3 text-[var(--muted)] hover:text-indigo-400 bg-[var(--card-bg)] hover:bg-[var(--card-hover)] rounded-lg text-sm transition-colors"
                    >
                      + Add Event
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Week View */}
            {calendarView === 'week' && (
              <div className="md:overflow-x-auto md:-mx-1 md:px-1">
              {/* A phone gets the days as a list: seven squeezed columns
                  had to be scrolled sideways and could not be read. */}
              <div className="grid grid-cols-1 md:grid-cols-7 gap-2 md:min-w-[640px]">
                {calendarDays.some(d => format(d, 'yyyy-MM-dd') < todayStr) && calendarDays.some(d => format(d, 'yyyy-MM-dd') >= todayStr) && (
                  <button onClick={() => setShowPastDays(v => !v)}
                          className="md:hidden text-left text-xs text-[var(--muted)] px-1 py-1">
                    {showPastDays ? '▲ Hide earlier days' : '▼ Show earlier days this week'}
                  </button>
                )}
                {tasksByDay.map(({ date, tasks: dayTasks }) => {
                  const dayStr = format(date, 'yyyy-MM-dd');
                  const dayEvents = events.filter(e => e.date === dayStr);
                  // On a phone the list starts at today; earlier days are
                  // behind a toggle so today is not a long scroll away.
                  const hideOnPhone = !showPastDays && dayStr < todayStr && calendarDays.some(d => format(d, 'yyyy-MM-dd') >= todayStr);

                  // Get suggested tasks for this day
                  const suggestedTasks: Array<Task & { suggestionKey: string; isOccurrence: boolean }> = [];
                  for (const [key, dateStr] of suggestedAssignments) {
                    if (dateStr !== dayStr) continue;
                    const { taskId, due } = occurrenceKey(key);
                    const task = tasks.find(t => t.id === taskId);
                    if (task) suggestedTasks.push({ ...task, suggestionKey: key, isOccurrence: !!due });
                  }

                  // Calculate AP for footer
                  const taskAP = dayTasks.reduce((sum, t) => sum + getDisplayAP(t.task), 0);
                  const eventAP = dayEvents.reduce((sum, e) => sum + (parseInt(e.actionPoints || '0') || suggestControls.defaultAP), 0);
                  const suggestedAP = suggestedTasks.reduce((sum, t) => sum + getDisplayAP(t), 0);
                  const totalAP = taskAP + eventAP + suggestedAP;
                  const suggestDay = suggestWeekDays.find(d => d.dateStr === dayStr);
                  const habitAPForDay = suggestDay?.habitAP ?? 0;
                  const recurringAPForDay = suggestDay?.recurringAP ?? 0;
                  const dayBudget = energy.budgetFor(dayStr);
                  const hasSuggestions = suggestedTasks.length > 0;
                  const ghosts = ghostsByDay.get(dayStr) ?? [];

                  return (
                    <div
                      key={date.toISOString()}
                      onDragOver={handleDragOver}
                      onDrop={(e) => handleDropOnDate(e, date)}
                      className={`md:min-h-[300px] ${hideOnPhone ? 'hidden md:block' : ''} ${draggedTaskId ? 'ring-2 ring-blue-500/30 ring-inset' : ''}`}
                    >
                      <button
                        onClick={() => navigateToDay(date)}
                        className={`w-full px-3 py-2 md:p-2 rounded-t-lg flex md:block items-baseline gap-2 text-left md:text-center cursor-pointer transition-opacity hover:opacity-80 ${isToday(date) ? 'bg-blue-600' : 'bg-[var(--card-bg)]'}`}
                      >
                        <p className={`text-sm md:text-xs ${isToday(date) ? 'text-blue-200' : 'text-[var(--muted)]'}`}>
                          {format(date, 'EEE')}
                        </p>
                        <p className="text-lg font-semibold text-white">
                          {format(date, 'd')}
                        </p>
                        {isToday(date) && <span className="md:hidden text-xs text-blue-200">Today</span>}
                      </button>
                      <div className="group bg-[var(--card-bg)] rounded-b-lg p-1.5 space-y-1.5 md:min-h-[250px]">
                        {dayEvents.map(event => renderCalendarEvent(event))}
                        {dayTasks.map(({ task, kind }) => renderCalendarTask(task, kind))}

                        {/* Later occurrences of repeating tasks. Unplanned ones
                            are faint and cost nothing; planned ones are solid
                            and count against the day. Drag or 📅 to plan one. */}
                        {ghosts.map(occ => (
                          <div key={occ.key}
                               draggable={!occ.skipped}
                               onDragStart={(e) => handleDragStart(e, occ.key)}
                               onDragEnd={handleDragEnd}
                               onClick={() => planOcc(occ)}
                               title={occ.skipped ? 'Skipped' : occ.plannedDate ? 'A planned occurrence of a repeating task' : 'An upcoming occurrence — tap to plan or skip it'}
                               className={`group/ghost rounded p-1.5 cursor-pointer flex items-start gap-1 ${
                                 occ.skipped ? 'border border-dotted border-[var(--border-color)] opacity-40'
                                 : occ.plannedDate ? 'bg-cyan-500/10 border border-cyan-500/50'
                                 : 'border border-dotted border-cyan-500/40 opacity-60 hover:opacity-90'
                               } ${draggedTaskId === occ.key ? 'opacity-30' : ''}`}>
                            <p className={`flex-1 text-sm md:text-xs line-clamp-2 ${occ.skipped ? 'line-through text-[var(--muted)]' : 'text-cyan-200'}`}>
                              ↻ {occ.task.taskName}
                            </p>
                            {!occ.skipped && !occ.plannedDate && <span className="text-[10px] text-cyan-300/80 flex-shrink-0">plan</span>}
                          </div>
                        ))}

                        {/* Suggested tasks (inline with dashed green border) */}
                        {suggestedTasks.map(task => {
                          const isPinned = pinnedTaskIds.has(task.suggestionKey);
                          return (
                            <div
                              key={task.suggestionKey}
                              className={`rounded p-1.5 transition-colors ${
                                isPinned
                                  ? 'border-2 border-green-500 bg-green-500/10'
                                  : 'border-2 border-dashed border-green-500/50 bg-green-500/5'
                              }`}
                            >
                              <div className="flex items-start gap-1">
                                <div className="flex-1 min-w-0">
                                  <p className="text-white text-xs line-clamp-2">{task.recurrence !== 'None' ? '↻ ' : ''}{task.taskName}</p>
                                  <div className="flex items-center gap-1 mt-0.5">
                                    <span className={`w-1.5 h-1.5 rounded-full ${getPriorityDotColor(task.taskPriority)}`}></span>
                                    {task.domain?.icon && <span className="text-[10px]">{task.domain.icon}</span>}
                                  </div>
                                </div>
                                <div className="flex items-center gap-0.5 flex-shrink-0">
                                  <button
                                    onClick={() => handleTogglePin(task.suggestionKey)}
                                    className={`p-0.5 rounded text-[10px] transition-colors ${
                                      isPinned
                                        ? 'text-green-400 hover:text-green-300'
                                        : 'text-[var(--muted)] hover:text-green-400'
                                    }`}
                                    title={isPinned ? 'Unpin' : 'Pin to this day'}
                                  >
                                    &#x1f4cc;
                                  </button>
                                  <button
                                    onClick={() => handleRemoveSuggestion(task.suggestionKey)}
                                    className="p-0.5 rounded text-[10px] text-[var(--muted)] hover:text-red-400 transition-colors"
                                    title="Remove suggestion"
                                  >
                                    &#x2715;
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}

                        {draggedTaskId && dayTasks.length === 0 && !hasSuggestions && (
                          <div className="p-2 text-center text-[var(--muted)] text-xs border-2 border-dashed border-[var(--border-color)] rounded">
                            Drop here
                          </div>
                        )}
                        <button
                          onClick={() => handleOpenCreateTask(date)}
                          className="w-full p-1.5 text-[var(--muted)] hover:text-white hover:bg-[var(--background)] rounded text-xs text-center opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                        >
                          + Add
                        </button>
                      </div>
                      {/* AP usage footer. The habit reservation is named
                          rather than silently deducted - a day that looks
                          empty because the gym already claimed it should say
                          so, or the planner just seems lazy. */}
                      {(hasSuggestions || suggestedAssignments.size > 0) && (
                        <div className={`text-center py-0.5 text-[10px] ${
                          totalAP + habitAPForDay + recurringAPForDay > dayBudget ? 'text-red-400' : 'text-[var(--muted)]'
                        }`}>
                          AP: {totalAP}/{dayBudget}
                          {habitAPForDay > 0 && (
                            <span title="Reserved for habits"> +{habitAPForDay}h</span>
                          )}
                          {recurringAPForDay > 0 && (
                            <span title="Planned occurrences of repeating tasks"> +{recurringAPForDay}↻</span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              </div>
            )}

            {/* Month View */}
            {calendarView === 'month' && (
              <div>
                {/* Day headers */}
                <div className="grid grid-cols-7 gap-1 mb-1">
                  {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => (
                    <div key={day} className="p-2 text-center text-xs text-[var(--muted)]">
                      {day}
                    </div>
                  ))}
                </div>
                {/* Calendar grid */}
                <div className="grid grid-cols-7 gap-1">
                  {tasksByDay.map(({ date, tasks: dayTasks }, index) => {
                    const isCurrentMonth = date.getMonth() === currentStart.getMonth();
                    return (
                      <div
                        key={date.toISOString()}
                        onDragOver={handleDragOver}
                        onDrop={(e) => handleDropOnDate(e, date)}
                        className={`min-h-[100px] rounded ${
                          isCurrentMonth ? 'bg-[var(--card-bg)]' : 'bg-[var(--card-bg)]/50'
                        } ${draggedTaskId ? 'ring-1 ring-blue-500/30 ring-inset' : ''} ${
                          isToday(date) ? 'ring-2 ring-blue-500' : ''
                        }`}
                      >
                        <button
                          onClick={() => navigateToDay(date)}
                          className={`w-full p-1 text-right hover:bg-[var(--background)] rounded-t transition-colors ${isCurrentMonth ? '' : 'opacity-40'}`}
                        >
                          <span className={`text-sm ${isToday(date) ? 'bg-blue-600 text-white px-1.5 py-0.5 rounded-full' : 'text-[var(--muted)] hover:text-white'}`}>
                            {format(date, 'd')}
                          </span>
                        </button>
                        <div className="px-1 pb-1 space-y-0.5 max-h-[70px] overflow-y-auto">
                          {(() => {
                            const dayStr = format(date, 'yyyy-MM-dd');
                            const dayEvents = events.filter(e => e.date === dayStr);
                            const allItems = [
                              ...dayEvents.map(e => ({ type: 'event' as const, item: e, kind: 'planned' as const })),
                              ...dayTasks.map(({ task, kind }) => ({ type: 'task' as const, item: task, kind })),
                            ];
                            const visibleItems = allItems.slice(0, 3);
                            const overflowCount = allItems.length - 3;
                            return (
                              <>
                                {visibleItems.map(({ type, item, kind }) =>
                                  type === 'event' ? (
                                    <div
                                      key={item.id}
                                      onClick={() => handleEditEvent(item as Event)}
                                      className="text-xs p-1 rounded truncate cursor-pointer bg-indigo-500/20 text-indigo-300 hover:opacity-80"
                                    >
                                      🕐 {(item as Event).eventName}
                                    </div>
                                  ) : (
                                    <div
                                      key={item.id}
                                      draggable
                                      onDragStart={(e) => handleDragStart(e, item.id)}
                                      onDragEnd={handleDragEnd}
                                      onClick={() => handleEditTask(item as Task)}
                                      className={`text-xs p-1 rounded truncate cursor-grab active:cursor-grabbing ${
                                        getTaskPriorityColor((item as Task).taskPriority)
                                      } ${kind === 'due' ? 'border border-dashed border-amber-500/60' : ''} hover:opacity-80 ${draggedTaskId === item.id ? 'opacity-50' : ''}`}
                                    >
                                      {(item as Task).taskName}
                                    </div>
                                  )
                                )}
                                {overflowCount > 0 && (
                                  <button
                                    onClick={() => navigateToDay(date)}
                                    className="text-xs text-[var(--muted)] hover:text-white text-center w-full transition-colors"
                                  >
                                    +{overflowCount} more
                                  </button>
                                )}
                              </>
                            );
                          })()}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Matrix View */}
      {mainView === 'matrix' && (
        <div>
          <div className="flex items-center gap-2 mb-4">
            <FilterButton filters={planFilters} values={filterValues} onChange={setFilterValues} />
            <div className="flex flex-wrap gap-1">
              {filterPresets.map(preset => {
                const colors = PRESET_COLOR_MAP[preset.color] || PRESET_COLOR_MAP.blue;
                const isActive = isPresetActive(preset);
                return (
                  <button
                    key={preset.id}
                    onClick={() => applyPreset(preset)}
                    className={`px-2 py-1 rounded text-xs transition-colors ${
                      isActive ? colors.active : colors.inactive
                    }`}
                  >
                    {preset.name}
                  </button>
                );
              })}
            </div>
          </div>
          <EisenhowerMatrix
          onPlan={setPlanTask} tasks={filteredActiveTasks} onTaskClick={handleEditTask} />
        </div>
      )}

      {/* Suggest Settings Modal */}
      <Modal
        isOpen={suggestSettingsOpen}
        onClose={() => setSuggestSettingsOpen(false)}
        title="Suggest Settings"
      >
        <SuggestControlsComponent
          controls={suggestControls}
          onChange={updateSuggestControls}
          domains={domains}
        />
      </Modal>

      {/* Task Modal */}
      <Modal
        isOpen={isTaskModalOpen}
        onClose={() => { setIsTaskModalOpen(false); setEditingTask(null); setSelectedDate(null); }}
        title={editingTask ? 'Edit Task' : 'Create Task'}
        maxWidth="lg"
      >
        <TaskForm
          task={editingTask}
          domains={domains}
          allTasks={tasks}
          projects={projects}
          onSubmit={handleTaskSubmit}
          onDelete={handleDeleteTask}
          onCancel={() => { setIsTaskModalOpen(false); setEditingTask(null); setSelectedDate(null); }}
        />
      </Modal>

      {/* Event Modal */}
      <Modal
        isOpen={isEventModalOpen}
        onClose={() => { setIsEventModalOpen(false); setEditingEvent(null); setSelectedEventDate(null); }}
        title={editingEvent ? 'Edit Event' : 'Create Event'}
        maxWidth="lg"
      >
        <EventForm
          event={editingEvent}
          domains={domains}
          onSubmit={handleEventSubmit}
          onCancel={() => { setIsEventModalOpen(false); setEditingEvent(null); setSelectedEventDate(null); }}
        />
      </Modal>
      <PlanSheet target={planTarget} onClose={() => setPlanTarget(null)} />
    </div>
  );
}
