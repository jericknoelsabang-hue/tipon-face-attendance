# Attendance Summary

The Summary replaces Timesheet & Overtime Estimates with one row per completed Time In–Time Out session. Its table and CSV use the same 12 columns. SHIFT shows the actual Philippine dates and punch times. COST CENTER is blank when no stored value is available; it is not inferred from Paygroup.

Rules: exact elapsed time without rounding or automatic break deduction; first 8 accumulated hours per member per Philippine Time In date are regular and remaining hours are overtime. 22:00–06:00 is the night window. Night diff. hrs is the regular-night subset and NDOT hrs is the overtime-night subset; neither is added to total elapsed hours again. One valid completed pair on the date is Per Day; multiple pairs are Per Hour. This tagging follows punch frequency, not a change to the member's employment or pay arrangement. Open, invalid, conflicted, longer-than-24-hour, or overlapping sessions are excluded from hour totals. Correct these in Attendance Logs.

Backend: install AttendanceSummary.gs in the existing attendance project. After `var actor=tp5Auth_(q);` in the existing router's authenticated section add:

```js
if(action==='attendanceSummary')return tp5AttendanceSummary_(actor,q);
```

The route allows existing admin/registrar roles and applies the existing organization scope. It reads corrected events and accepts optional `from` and `to` dates. It does not mutate the event ledger or existing attendance report. Run `testTIPONAttendanceSummary`, save, and update the existing web app deployment with a new version, keeping its URL and permissions. The web Summary computes the matching rules locally from synchronized attendance, including offline pairs.

Validation: `node --test tests/regression.cjs tests/summary.cjs`.
