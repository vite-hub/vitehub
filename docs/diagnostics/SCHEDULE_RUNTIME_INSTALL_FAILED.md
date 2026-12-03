---
description: The Process Runtime did not install, so the server cannot deliver started Schedules.
---

`startSchedule()` returns this error without storing the Schedule. The `schedule.start` operation reports the same error with status 503. Read `error.cause` in server code or check the startup log for the install error. Fix that error, then restart the server before you try again.
