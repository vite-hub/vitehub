# {{ data.source }}

::if{:condition="data.ran"}
Commit `{{ data.commit }}`: {{ data.summary }}

:insert{:markdown="data.checks"}
::else
The checks did not run: {{ data.sandbox }}
::
::

[Open the run](){:href="data.url"}
