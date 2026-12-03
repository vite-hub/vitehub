---
subject: "Nightly review: {{ data.failed }} of {{ data.total }} repositories need attention"
---

# Nightly review

Started {{ data.batch }}.

:insert{:markdown="data.rows"}

::if{:condition="data.url"}
[Open Jobs](){:href="data.url"}
::
