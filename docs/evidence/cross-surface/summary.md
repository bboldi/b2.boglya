# Cross-surface workflows

Playwright polls the open Runtime for each DOM check, with a 5000 ms bound. Measurements start at the named response.
The MCP read and denial rows confirm the DOM after the response. The web write and Governance rows measure the changes that drive the DOM.

| Workflow | Outcome | Response | DOM check | Convergence (ms) |
| --- | --- | --- | --- | ---: |
| [01-agent-to-web](01-agent-to-web.json) | passed | Agent creates Bread | Bread appears | 99 |
| [01-agent-to-web](01-agent-to-web.json) | passed | Agent renames Milk | The Runtime shows Oat milk in place of Milk | 105 |
| [01-agent-to-web](01-agent-to-web.json) | passed | Agent marks both Records bought | Both Records are checked | 94 |
| [02-web-to-agent](02-web-to-agent.json) | passed | Person checks Bought | The Runtime shows Bought | 32 |
| [02-web-to-agent](02-web-to-agent.json) | passed | Agent reads Milk | Bought is still checked | 18 |
| [03-extend-and-use](03-extend-and-use.json) | passed | Agent adds the Packing View, Packing note Field and Mark packed Action | Packing appears in navigation | 78 |
| [04-restore-open-view](04-restore-open-view.json) | passed | Agent adds Packing | Packing appears in navigation | 85 |
| [04-restore-open-view](04-restore-open-view.json) | passed | Agent restores the previous App Spec Version | The Runtime removes Packing from navigation and shows “This page could not be found.” in the content area | 97 |
| [04-restore-open-view](04-restore-open-view.json) | passed | Agent restores the previous App Spec Version | The person clicks List in navigation and sees Milk. Packing note and Mark packed are gone | — |
| [05-access-change](05-access-change.json) | passed | Contributor’s Agent marks Milk bought | The Contributor can still operate Bought | 85 |
| [05-access-change](05-access-change.json) | passed | Owner demotes the Contributor to Viewer through Governance | The Viewer sees Milk with read-only Controls | 69 |
| [05-access-change](05-access-change.json) | passed | Viewer’s Agent cannot change Bought | Bought stays read-only after the denied write | 20 |
