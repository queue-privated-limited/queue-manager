# KPIs, Success Metrics & Analytics Plan

> **Jira Traceability**: `QM-5` (Insights, QA & v0.1.0 Launch), `QM-16` (Build service provider Insights tab and event tracking)

---

## 1. North Star & Product KPIs

| Category | Metric | Target (MVP) |
| :--- | :--- | :--- |
| **Activation** | % of registered `SERVICE_PROVIDER`s who create a location & serve ≥1 queue entry | ≥ 60% |
| **Efficiency** | Average queue intake time for `OPERATOR` walk-in entry (`name, gender, age, number`) | < 20 seconds |
| **User Value** | % of `USER`s who arrive & complete appointment after receiving SMS/WhatsApp notification | ≥ 80% |
| **Reliability** | API p95 latency for queue position & status updates | < 300 ms |
| **Quality** | Automated test coverage on core queue state transitions & RBAC | ≥ 80% |

---

## 2. Event Tracking Plan

Core domain events to emit (can be wired to PostHog / GA4 / Amplitude in `QM-16`):

| Event Name | Actor | Properties |
| :--- | :--- | :--- |
| `user_registered` | Any | `role` (`USER` \| `OPERATOR` \| `SERVICE_PROVIDER`) |
| `location_created` | `SERVICE_PROVIDER` | `location_id`, `category` (`clinic`, `salon`, `hospital`, etc.) |
| `queue_joined` | `USER` | `location_id`, `entry_type` (`ONLINE`) |
| `walkin_added` | `OPERATOR` \| `SERVICE_PROVIDER` | `location_id`, `entry_type` (`WALK_IN`), `operator_absent` (`bool`) |
| `notification_sent` | System | `channel` (`SMS` \| `WHATSAPP`), `queue_position` |
| `appointment_completed` | `SERVICE_PROVIDER` | `location_id`, `wait_duration_sec`, `has_notes` (`bool`) |
| `appointment_cancelled` | `USER` \| `OPERATOR` | `location_id`, `reason` |
