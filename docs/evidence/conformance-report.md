# HTTP and MCP conformance

571 passed / 571 observed.

Agent Grants apply to MCP. The HTTP session column uses the same person and App role.

| Operation | App role | Agent Grant | Surface | Expected | Observed | Result |
| --- | --- | --- | --- | --- | --- | --- |
| Describe App | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · owner | PASS |
| Describe App | owner | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · owner | PASS |
| Get Shared Record | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · shared | PASS |
| Get Shared Record | owner | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · shared | PASS |
| History for Shared Record | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Shared Record | owner | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Own Private Record | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Own Private Record | owner | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Own Private Record | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Own Private Record | owner | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Other Private Record | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Other Private Record | owner | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Other Private Record | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Other Private Record | owner | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Query visible Records | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · 7 visible Records | PASS |
| Query visible Records | owner | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · 7 visible Records | PASS |
| Sum visible quantity | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · sum 118 across 7 Records | PASS |
| Sum visible quantity | owner | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · sum 118 across 7 Records | PASS |
| Read App History | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · only visible events | PASS |
| Read App History | owner | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · only visible events | PASS |
| Resolve Relation to Private Record | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · resolved | PASS |
| Resolve Relation to Private Record | owner | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · resolved | PASS |
| Update Own Private Record | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 11, one update event | PASS |
| Update Own Private Record | owner | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Update Other Private Record | owner | read | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Update Other Private Record | owner | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Run Action on Shared Record | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 21, one Action history event | PASS |
| Run Action on Shared Record | owner | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Run Action on Other Private Record | owner | read | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Run Action on Other Private Record | owner | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Bulk update Shared Records | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · two quantities set to 31, two update events | PASS |
| Bulk update Shared Records | owner | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Bulk update with Other Private Record | owner | read | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Bulk update with Other Private Record | owner | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Update App Spec | owner | read | HTTP session | ALLOW | ALLOW (HTTP 200) · App Spec Version advanced once | PASS |
| Update App Spec | owner | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Describe App | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · owner | PASS |
| Describe App | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · owner | PASS |
| Get Shared Record | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · shared | PASS |
| Get Shared Record | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · shared | PASS |
| History for Shared Record | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Shared Record | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Own Private Record | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Own Private Record | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Own Private Record | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Own Private Record | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Other Private Record | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Other Private Record | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Other Private Record | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Other Private Record | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Query visible Records | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · 7 visible Records | PASS |
| Query visible Records | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · 7 visible Records | PASS |
| Sum visible quantity | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · sum 118 across 7 Records | PASS |
| Sum visible quantity | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · sum 118 across 7 Records | PASS |
| Read App History | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · only visible events | PASS |
| Read App History | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · only visible events | PASS |
| Resolve Relation to Private Record | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · resolved | PASS |
| Resolve Relation to Private Record | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · resolved | PASS |
| Update Own Private Record | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 11, one update event | PASS |
| Update Own Private Record | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · quantity 11, one update event | PASS |
| Update Other Private Record | owner | read+write | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Update Other Private Record | owner | read+write | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Run Action on Shared Record | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 21, one Action history event | PASS |
| Run Action on Shared Record | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · quantity 21, one Action history event | PASS |
| Run Action on Other Private Record | owner | read+write | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Run Action on Other Private Record | owner | read+write | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Bulk update Shared Records | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · two quantities set to 31, two update events | PASS |
| Bulk update Shared Records | owner | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · two quantities set to 31, two update events | PASS |
| Bulk update with Other Private Record | owner | read+write | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Bulk update with Other Private Record | owner | read+write | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Update App Spec | owner | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · App Spec Version advanced once | PASS |
| Update App Spec | owner | read+write | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Describe App | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · owner | PASS |
| Describe App | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · owner | PASS |
| Get Shared Record | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · shared | PASS |
| Get Shared Record | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · shared | PASS |
| History for Shared Record | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Shared Record | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Own Private Record | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Own Private Record | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Own Private Record | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Own Private Record | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Other Private Record | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Other Private Record | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Other Private Record | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Other Private Record | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Query visible Records | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · 7 visible Records | PASS |
| Query visible Records | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · 7 visible Records | PASS |
| Sum visible quantity | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · sum 118 across 7 Records | PASS |
| Sum visible quantity | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · sum 118 across 7 Records | PASS |
| Read App History | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · only visible events | PASS |
| Read App History | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · only visible events | PASS |
| Resolve Relation to Private Record | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · resolved | PASS |
| Resolve Relation to Private Record | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · resolved | PASS |
| Update Own Private Record | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 11, one update event | PASS |
| Update Own Private Record | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · quantity 11, one update event | PASS |
| Update Other Private Record | owner | build | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Update Other Private Record | owner | build | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Run Action on Shared Record | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 21, one Action history event | PASS |
| Run Action on Shared Record | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · quantity 21, one Action history event | PASS |
| Run Action on Other Private Record | owner | build | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Run Action on Other Private Record | owner | build | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Bulk update Shared Records | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · two quantities set to 31, two update events | PASS |
| Bulk update Shared Records | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · two quantities set to 31, two update events | PASS |
| Bulk update with Other Private Record | owner | build | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Bulk update with Other Private Record | owner | build | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Update App Spec | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) · App Spec Version advanced once | PASS |
| Update App Spec | owner | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · App Spec Version advanced once | PASS |
| Describe App | editor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · editor | PASS |
| Describe App | editor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · editor | PASS |
| Get Shared Record | editor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · shared | PASS |
| Get Shared Record | editor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · shared | PASS |
| History for Shared Record | editor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Shared Record | editor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Own Private Record | editor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Own Private Record | editor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Own Private Record | editor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Own Private Record | editor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Other Private Record | editor | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Other Private Record | editor | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Other Private Record | editor | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Other Private Record | editor | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Query visible Records | editor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · 2 visible Records | PASS |
| Query visible Records | editor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · 2 visible Records | PASS |
| Sum visible quantity | editor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · sum 5 across 2 Records | PASS |
| Sum visible quantity | editor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · sum 5 across 2 Records | PASS |
| Read App History | editor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · only visible events | PASS |
| Read App History | editor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · only visible events | PASS |
| Resolve Relation to Private Record | editor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · hidden | PASS |
| Resolve Relation to Private Record | editor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · hidden | PASS |
| Update Own Private Record | editor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 11, one update event | PASS |
| Update Own Private Record | editor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Update Other Private Record | editor | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Other Private Record | editor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Run Action on Shared Record | editor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 21, one Action history event | PASS |
| Run Action on Shared Record | editor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Run Action on Other Private Record | editor | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Run Action on Other Private Record | editor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Bulk update Shared Records | editor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · two quantities set to 31, two update events | PASS |
| Bulk update Shared Records | editor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Bulk update with Other Private Record | editor | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Bulk update with Other Private Record | editor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Update App Spec | editor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · App Spec Version advanced once | PASS |
| Update App Spec | editor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Describe App | editor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · editor | PASS |
| Describe App | editor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · editor | PASS |
| Get Shared Record | editor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · shared | PASS |
| Get Shared Record | editor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · shared | PASS |
| History for Shared Record | editor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Shared Record | editor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Own Private Record | editor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Own Private Record | editor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Own Private Record | editor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Own Private Record | editor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Other Private Record | editor | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Other Private Record | editor | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Other Private Record | editor | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Other Private Record | editor | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Query visible Records | editor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · 2 visible Records | PASS |
| Query visible Records | editor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · 2 visible Records | PASS |
| Sum visible quantity | editor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · sum 5 across 2 Records | PASS |
| Sum visible quantity | editor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · sum 5 across 2 Records | PASS |
| Read App History | editor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · only visible events | PASS |
| Read App History | editor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · only visible events | PASS |
| Resolve Relation to Private Record | editor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · hidden | PASS |
| Resolve Relation to Private Record | editor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · hidden | PASS |
| Update Own Private Record | editor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 11, one update event | PASS |
| Update Own Private Record | editor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · quantity 11, one update event | PASS |
| Update Other Private Record | editor | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Other Private Record | editor | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Run Action on Shared Record | editor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 21, one Action history event | PASS |
| Run Action on Shared Record | editor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · quantity 21, one Action history event | PASS |
| Run Action on Other Private Record | editor | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Run Action on Other Private Record | editor | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Bulk update Shared Records | editor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · two quantities set to 31, two update events | PASS |
| Bulk update Shared Records | editor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · two quantities set to 31, two update events | PASS |
| Bulk update with Other Private Record | editor | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Bulk update with Other Private Record | editor | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Update App Spec | editor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · App Spec Version advanced once | PASS |
| Update App Spec | editor | read+write | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Describe App | editor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · editor | PASS |
| Describe App | editor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · editor | PASS |
| Get Shared Record | editor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · shared | PASS |
| Get Shared Record | editor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · shared | PASS |
| History for Shared Record | editor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Shared Record | editor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Own Private Record | editor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Own Private Record | editor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Own Private Record | editor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Own Private Record | editor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Other Private Record | editor | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Other Private Record | editor | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Other Private Record | editor | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Other Private Record | editor | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Query visible Records | editor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · 2 visible Records | PASS |
| Query visible Records | editor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · 2 visible Records | PASS |
| Sum visible quantity | editor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · sum 5 across 2 Records | PASS |
| Sum visible quantity | editor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · sum 5 across 2 Records | PASS |
| Read App History | editor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · only visible events | PASS |
| Read App History | editor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · only visible events | PASS |
| Resolve Relation to Private Record | editor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · hidden | PASS |
| Resolve Relation to Private Record | editor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · hidden | PASS |
| Update Own Private Record | editor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 11, one update event | PASS |
| Update Own Private Record | editor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · quantity 11, one update event | PASS |
| Update Other Private Record | editor | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Other Private Record | editor | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Run Action on Shared Record | editor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 21, one Action history event | PASS |
| Run Action on Shared Record | editor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · quantity 21, one Action history event | PASS |
| Run Action on Other Private Record | editor | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Run Action on Other Private Record | editor | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Bulk update Shared Records | editor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · two quantities set to 31, two update events | PASS |
| Bulk update Shared Records | editor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · two quantities set to 31, two update events | PASS |
| Bulk update with Other Private Record | editor | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Bulk update with Other Private Record | editor | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Update App Spec | editor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · App Spec Version advanced once | PASS |
| Update App Spec | editor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · App Spec Version advanced once | PASS |
| Describe App | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · contributor | PASS |
| Describe App | contributor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · contributor | PASS |
| Get Shared Record | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · shared | PASS |
| Get Shared Record | contributor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · shared | PASS |
| History for Shared Record | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Shared Record | contributor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Own Private Record | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Own Private Record | contributor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Own Private Record | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Own Private Record | contributor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Other Private Record | contributor | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Other Private Record | contributor | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Other Private Record | contributor | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Other Private Record | contributor | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Query visible Records | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · 2 visible Records | PASS |
| Query visible Records | contributor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · 2 visible Records | PASS |
| Sum visible quantity | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · sum 5 across 2 Records | PASS |
| Sum visible quantity | contributor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · sum 5 across 2 Records | PASS |
| Read App History | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · only visible events | PASS |
| Read App History | contributor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · only visible events | PASS |
| Resolve Relation to Private Record | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · hidden | PASS |
| Resolve Relation to Private Record | contributor | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · hidden | PASS |
| Update Own Private Record | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 11, one update event | PASS |
| Update Own Private Record | contributor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Update Other Private Record | contributor | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Other Private Record | contributor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Run Action on Shared Record | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 21, one Action history event | PASS |
| Run Action on Shared Record | contributor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Run Action on Other Private Record | contributor | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Run Action on Other Private Record | contributor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Bulk update Shared Records | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · two quantities set to 31, two update events | PASS |
| Bulk update Shared Records | contributor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Bulk update with Other Private Record | contributor | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Bulk update with Other Private Record | contributor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Update App Spec | contributor | read | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Update App Spec | contributor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Describe App | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · contributor | PASS |
| Describe App | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · contributor | PASS |
| Get Shared Record | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · shared | PASS |
| Get Shared Record | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · shared | PASS |
| History for Shared Record | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Shared Record | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Own Private Record | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Own Private Record | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Own Private Record | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Own Private Record | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Other Private Record | contributor | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Other Private Record | contributor | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Other Private Record | contributor | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Other Private Record | contributor | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Query visible Records | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · 2 visible Records | PASS |
| Query visible Records | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · 2 visible Records | PASS |
| Sum visible quantity | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · sum 5 across 2 Records | PASS |
| Sum visible quantity | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · sum 5 across 2 Records | PASS |
| Read App History | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · only visible events | PASS |
| Read App History | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · only visible events | PASS |
| Resolve Relation to Private Record | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · hidden | PASS |
| Resolve Relation to Private Record | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · hidden | PASS |
| Update Own Private Record | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 11, one update event | PASS |
| Update Own Private Record | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · quantity 11, one update event | PASS |
| Update Other Private Record | contributor | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Other Private Record | contributor | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Run Action on Shared Record | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 21, one Action history event | PASS |
| Run Action on Shared Record | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · quantity 21, one Action history event | PASS |
| Run Action on Other Private Record | contributor | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Run Action on Other Private Record | contributor | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Bulk update Shared Records | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · two quantities set to 31, two update events | PASS |
| Bulk update Shared Records | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · two quantities set to 31, two update events | PASS |
| Bulk update with Other Private Record | contributor | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Bulk update with Other Private Record | contributor | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Update App Spec | contributor | read+write | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Update App Spec | contributor | read+write | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Describe App | contributor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · contributor | PASS |
| Describe App | contributor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · contributor | PASS |
| Get Shared Record | contributor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · shared | PASS |
| Get Shared Record | contributor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · shared | PASS |
| History for Shared Record | contributor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Shared Record | contributor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Own Private Record | contributor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Own Private Record | contributor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Own Private Record | contributor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Own Private Record | contributor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Other Private Record | contributor | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Other Private Record | contributor | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Other Private Record | contributor | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Other Private Record | contributor | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Query visible Records | contributor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · 2 visible Records | PASS |
| Query visible Records | contributor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · 2 visible Records | PASS |
| Sum visible quantity | contributor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · sum 5 across 2 Records | PASS |
| Sum visible quantity | contributor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · sum 5 across 2 Records | PASS |
| Read App History | contributor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · only visible events | PASS |
| Read App History | contributor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · only visible events | PASS |
| Resolve Relation to Private Record | contributor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · hidden | PASS |
| Resolve Relation to Private Record | contributor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · hidden | PASS |
| Update Own Private Record | contributor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 11, one update event | PASS |
| Update Own Private Record | contributor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · quantity 11, one update event | PASS |
| Update Other Private Record | contributor | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Other Private Record | contributor | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Run Action on Shared Record | contributor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · quantity 21, one Action history event | PASS |
| Run Action on Shared Record | contributor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · quantity 21, one Action history event | PASS |
| Run Action on Other Private Record | contributor | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Run Action on Other Private Record | contributor | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Bulk update Shared Records | contributor | build | HTTP session | ALLOW | ALLOW (HTTP 200) · two quantities set to 31, two update events | PASS |
| Bulk update Shared Records | contributor | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · two quantities set to 31, two update events | PASS |
| Bulk update with Other Private Record | contributor | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Bulk update with Other Private Record | contributor | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Update App Spec | contributor | build | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Update App Spec | contributor | build | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Describe App | viewer | read | HTTP session | ALLOW | ALLOW (HTTP 200) · viewer | PASS |
| Describe App | viewer | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · viewer | PASS |
| Get Shared Record | viewer | read | HTTP session | ALLOW | ALLOW (HTTP 200) · shared | PASS |
| Get Shared Record | viewer | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · shared | PASS |
| History for Shared Record | viewer | read | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Shared Record | viewer | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Own Private Record | viewer | read | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Own Private Record | viewer | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Own Private Record | viewer | read | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Own Private Record | viewer | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Other Private Record | viewer | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Other Private Record | viewer | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Other Private Record | viewer | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Other Private Record | viewer | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Query visible Records | viewer | read | HTTP session | ALLOW | ALLOW (HTTP 200) · 2 visible Records | PASS |
| Query visible Records | viewer | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · 2 visible Records | PASS |
| Sum visible quantity | viewer | read | HTTP session | ALLOW | ALLOW (HTTP 200) · sum 5 across 2 Records | PASS |
| Sum visible quantity | viewer | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · sum 5 across 2 Records | PASS |
| Read App History | viewer | read | HTTP session | ALLOW | ALLOW (HTTP 200) · only visible events | PASS |
| Read App History | viewer | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · only visible events | PASS |
| Resolve Relation to Private Record | viewer | read | HTTP session | ALLOW | ALLOW (HTTP 200) · hidden | PASS |
| Resolve Relation to Private Record | viewer | read | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · hidden | PASS |
| Update Own Private Record | viewer | read | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Update Own Private Record | viewer | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Update Other Private Record | viewer | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Other Private Record | viewer | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Run Action on Shared Record | viewer | read | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Run Action on Shared Record | viewer | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Run Action on Other Private Record | viewer | read | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Run Action on Other Private Record | viewer | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Bulk update Shared Records | viewer | read | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Bulk update Shared Records | viewer | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Bulk update with Other Private Record | viewer | read | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Bulk update with Other Private Record | viewer | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Update App Spec | viewer | read | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Update App Spec | viewer | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Describe App | viewer | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · viewer | PASS |
| Describe App | viewer | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · viewer | PASS |
| Get Shared Record | viewer | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · shared | PASS |
| Get Shared Record | viewer | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · shared | PASS |
| History for Shared Record | viewer | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Shared Record | viewer | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Own Private Record | viewer | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Own Private Record | viewer | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Own Private Record | viewer | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Own Private Record | viewer | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Other Private Record | viewer | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Other Private Record | viewer | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Other Private Record | viewer | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Other Private Record | viewer | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Query visible Records | viewer | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · 2 visible Records | PASS |
| Query visible Records | viewer | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · 2 visible Records | PASS |
| Sum visible quantity | viewer | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · sum 5 across 2 Records | PASS |
| Sum visible quantity | viewer | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · sum 5 across 2 Records | PASS |
| Read App History | viewer | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · only visible events | PASS |
| Read App History | viewer | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · only visible events | PASS |
| Resolve Relation to Private Record | viewer | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · hidden | PASS |
| Resolve Relation to Private Record | viewer | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · hidden | PASS |
| Update Own Private Record | viewer | read+write | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Update Own Private Record | viewer | read+write | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Update Other Private Record | viewer | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Other Private Record | viewer | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Run Action on Shared Record | viewer | read+write | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Run Action on Shared Record | viewer | read+write | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Run Action on Other Private Record | viewer | read+write | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Run Action on Other Private Record | viewer | read+write | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Bulk update Shared Records | viewer | read+write | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Bulk update Shared Records | viewer | read+write | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Bulk update with Other Private Record | viewer | read+write | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Bulk update with Other Private Record | viewer | read+write | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Update App Spec | viewer | read+write | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Update App Spec | viewer | read+write | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Describe App | viewer | build | HTTP session | ALLOW | ALLOW (HTTP 200) · viewer | PASS |
| Describe App | viewer | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · viewer | PASS |
| Get Shared Record | viewer | build | HTTP session | ALLOW | ALLOW (HTTP 200) · shared | PASS |
| Get Shared Record | viewer | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · shared | PASS |
| History for Shared Record | viewer | build | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Shared Record | viewer | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Own Private Record | viewer | build | HTTP session | ALLOW | ALLOW (HTTP 200) · private | PASS |
| Get Own Private Record | viewer | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · private | PASS |
| History for Own Private Record | viewer | build | HTTP session | ALLOW | ALLOW (HTTP 200) · one visible creation event | PASS |
| History for Own Private Record | viewer | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · one visible creation event | PASS |
| Get Other Private Record | viewer | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Other Private Record | viewer | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Other Private Record | viewer | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Other Private Record | viewer | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Query visible Records | viewer | build | HTTP session | ALLOW | ALLOW (HTTP 200) · 2 visible Records | PASS |
| Query visible Records | viewer | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · 2 visible Records | PASS |
| Sum visible quantity | viewer | build | HTTP session | ALLOW | ALLOW (HTTP 200) · sum 5 across 2 Records | PASS |
| Sum visible quantity | viewer | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · sum 5 across 2 Records | PASS |
| Read App History | viewer | build | HTTP session | ALLOW | ALLOW (HTTP 200) · only visible events | PASS |
| Read App History | viewer | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · only visible events | PASS |
| Resolve Relation to Private Record | viewer | build | HTTP session | ALLOW | ALLOW (HTTP 200) · hidden | PASS |
| Resolve Relation to Private Record | viewer | build | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · hidden | PASS |
| Update Own Private Record | viewer | build | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Update Own Private Record | viewer | build | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Update Other Private Record | viewer | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Other Private Record | viewer | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Run Action on Shared Record | viewer | build | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Run Action on Shared Record | viewer | build | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Run Action on Other Private Record | viewer | build | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Run Action on Other Private Record | viewer | build | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Bulk update Shared Records | viewer | build | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Bulk update Shared Records | viewer | build | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Bulk update with Other Private Record | viewer | build | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Bulk update with Other Private Record | viewer | build | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Update App Spec | viewer | build | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Update App Spec | viewer | build | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Describe App | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Describe App | non-member | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Get Shared Record | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Shared Record | non-member | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Shared Record | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Shared Record | non-member | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Get Own Private Record | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Own Private Record | non-member | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Own Private Record | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Own Private Record | non-member | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Get Other Private Record | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Other Private Record | non-member | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Other Private Record | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Other Private Record | non-member | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Query visible Records | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Query visible Records | non-member | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Sum visible quantity | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Sum visible quantity | non-member | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Read App History | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Read App History | non-member | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Resolve Relation to Private Record | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Resolve Relation to Private Record | non-member | read | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Update Own Private Record | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Own Private Record | non-member | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Update Other Private Record | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Other Private Record | non-member | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Run Action on Shared Record | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Run Action on Shared Record | non-member | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Run Action on Other Private Record | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Run Action on Other Private Record | non-member | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Bulk update Shared Records | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Bulk update Shared Records | non-member | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Bulk update with Other Private Record | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Bulk update with Other Private Record | non-member | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Update App Spec | non-member | read | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update App Spec | non-member | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Describe App | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Describe App | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Get Shared Record | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Shared Record | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Shared Record | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Shared Record | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Get Own Private Record | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Own Private Record | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Own Private Record | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Own Private Record | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Get Other Private Record | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Other Private Record | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Other Private Record | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Other Private Record | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Query visible Records | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Query visible Records | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Sum visible quantity | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Sum visible quantity | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Read App History | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Read App History | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Resolve Relation to Private Record | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Resolve Relation to Private Record | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Update Own Private Record | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Own Private Record | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Update Other Private Record | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Other Private Record | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Run Action on Shared Record | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Run Action on Shared Record | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Run Action on Other Private Record | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Run Action on Other Private Record | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Bulk update Shared Records | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Bulk update Shared Records | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Bulk update with Other Private Record | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Bulk update with Other Private Record | non-member | read+write | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Update App Spec | non-member | read+write | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update App Spec | non-member | read+write | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Describe App | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Describe App | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Get Shared Record | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Shared Record | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Shared Record | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Shared Record | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Get Own Private Record | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Own Private Record | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Own Private Record | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Own Private Record | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Get Other Private Record | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Get Other Private Record | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| History for Other Private Record | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| History for Other Private Record | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Query visible Records | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Query visible Records | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Sum visible quantity | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Sum visible quantity | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Read App History | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Read App History | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Resolve Relation to Private Record | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Resolve Relation to Private Record | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Update Own Private Record | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Own Private Record | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Update Other Private Record | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update Other Private Record | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Run Action on Shared Record | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Run Action on Shared Record | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Run Action on Other Private Record | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Run Action on Other Private Record | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Bulk update Shared Records | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Bulk update Shared Records | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Bulk update with Other Private Record | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Bulk update with Other Private Record | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Update App Spec | non-member | build | HTTP session | NOT_FOUND | NOT_FOUND (HTTP 404) | PASS |
| Update App Spec | non-member | build | MCP | NOT_FOUND | NOT_FOUND (HTTP 200 / MCP result) | PASS |
| Initial idempotent bulk write | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · two quantities at 7, one update event per Record | PASS |
| Initial idempotent bulk write | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · two quantities at 7, one update event per Record | PASS |
| Replay with original rights | contributor | read+write | HTTP session | ALLOW | ALLOW (HTTP 200) · two quantities at 7, one update event per Record | PASS |
| Replay with original rights | contributor | read+write | MCP | ALLOW | ALLOW (HTTP 200 / MCP result) · two quantities at 7, one update event per Record | PASS |
| Replay after demotion | viewer | read+write | HTTP session | FORBIDDEN | FORBIDDEN (HTTP 403) | PASS |
| Replay after demotion | viewer | read+write | MCP | FORBIDDEN | FORBIDDEN (HTTP 200 / MCP result) | PASS |
| Replay after write grant removal | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · two quantities at 7, one update event per Record | PASS |
| Replay after write grant removal | contributor | read | MCP | INSUFFICIENT_GRANT | INSUFFICIENT_GRANT (HTTP 403) | PASS |
| Replay after connection revocation | contributor | read | HTTP session | ALLOW | ALLOW (HTTP 200) · two quantities at 7, one update event per Record | PASS |
| Replay after connection revocation | contributor | read | MCP | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Share App with a Circle member | owner | build | HTTP bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Share App with a Circle member | owner | build | HTTP session + bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Change App Member role | owner | build | HTTP bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Change App Member role | owner | build | HTTP session + bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Delete App | owner | build | HTTP bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Delete App | owner | build | HTTP session + bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Purge Record Trash | owner | build | HTTP bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Purge Record Trash | owner | build | HTTP session + bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Purge App Trash | owner | build | HTTP bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Purge App Trash | owner | build | HTTP session + bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Read Circle settings | owner | build | HTTP bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Read Circle settings | owner | build | HTTP session + bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Update Circle settings | owner | build | HTTP bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Update Circle settings | owner | build | HTTP session + bearer | UNAUTHORIZED | UNAUTHORIZED (HTTP 401) | PASS |
| Share App with a Circle member | owner | build | HTTP session | ALLOW | ALLOW (HTTP 204) | PASS |
| Change App Member role | owner | build | HTTP session | ALLOW | ALLOW (HTTP 204) | PASS |
| Delete App | owner | build | HTTP session | ALLOW | ALLOW (HTTP 204) | PASS |
| Purge Record Trash | owner | build | HTTP session | ALLOW | ALLOW (HTTP 204) | PASS |
| Purge App Trash | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) | PASS |
| Read Circle settings | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) | PASS |
| Update Circle settings | owner | build | HTTP session | ALLOW | ALLOW (HTTP 200) | PASS |
