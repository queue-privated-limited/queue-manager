# User Personas & End-to-End Journeys

> **Jira Traceability**: `QM-3` (Core Queue & Appointment Engine), `QM-10`–`QM-13`  
> **Source Diagram**: `docs/01-product/diagrams/UX-flow.drawio` (6 diagrams)

---

## 1. User Roles (System RBAC)

From `UX-flow.drawio` (`register-flow`, `home-page`), the platform has **3 core roles**:

| Role | Description | Home Navigation Tabs |
| :--- | :--- | :--- |
| **`USER`** | End-customer / patient / student joining a queue or booking an appointment | `Queue`, `Profile` |
| **`OPERATOR`** | Front-desk / receptionist / staff managing walk-ins and queue intake | `Queue`, `Profile` |
| **`SERVICE_PROVIDER`** | Doctor / salon owner / service specialist serving the queue and viewing analytics | `Queue`, `Insights`, `Profile` |

---

## 2. Primary Personas

### Persona 1: Rohit, 30 — Patient at Popular Doctor Clinics (`USER`)
- **Context**: Visits busy local clinics (e.g., Dr. Rohikar, Dr. Shrigaonkar) where walk-in waits stretch for hours.
- **Pain Points**: Wastes hours in crowded waiting rooms; no visibility into current queue position.
- **Goals**: Book from home or while traveling; track live queue position; arrive just before his turn.
- **Tech Comfort**: Familiar with consumer apps like Ola, Rapido, UTS, and IRCTC.

### Persona 2: OPD Patients — Big Hospitals & Diagnostic Centers (`USER`)
- **Context**: High-volume outpatient departments (e.g., Holy Spirit, Cooper) and diagnostic labs.
- **Pain Points**: Overcrowded OPD halls, manual registration chaos, frustrated patients.
- **Goals**: Streamlined digital OPD queues and timely **SMS / WhatsApp notifications** when their turn approaches.

---

## 3. Secondary Personas

### Persona 3: Salon Owner (`SERVICE_PROVIDER` / `OPERATOR`)
- **Context**: Salons & Spas handling both scheduled clients and walk-ins.
- **Pain Points**: Walk-in customers leave when wait times look long or unpredictable.
- **Goals**: Combine pre-bookings and walk-in queues on **one unified dashboard**.

### Persona 4: Aniket, 27, Bike Rider (`USER`)
- **Context**: High-footfall public queues — petrol pumps at peak hours (20+ min wait), popular temples/Ganpati darshan (4+ hr queues).
- **Pain Points**: No way to know wait time before arriving on-site.
- **Goals**: Check real-time wait time / queue length before leaving home.

### Persona 5: Students & Parents — Colleges (`USER`)
- **Context**: College admissions & fee submission counters during peak season.
- **Pain Points**: Long physical lines; manual paper tokens get lost or cause disputes.
- **Goals**: Smart digital token/queue to save time and reduce counter chaos.

---

## 4. End-to-End UX Flows

Mapped directly from `UX-flow.drawio`:

### A. Registration & Login (`register-flow`, `login-flow`)
1. **Login**: Check if registered → enter `login id` + `password` → validate credentials (with `Forgot Password?` recovery) → route to role-specific Home Page.
2. **Register**:
   - `USER` & `SERVICE_PROVIDER`: Self-register with `name, email, password, DOB`. `USER` also gives a **phone number** (required, used for SMS/WhatsApp turn alerts and queue join; `QM-30`). Service providers add `service related info` & `Organization`.
   - `OPERATOR`: Invited by an `Organization` `SERVICE_PROVIDER` and bound to a `ServiceLocation` (no open public `OPERATOR` self-signup).

### B. User Journey (`user` diagram)
- **Registered User**: `home page` → `login page` → `select service location` → `Create Appointment` → `User added to queue` → view `User's queue position` → `Wait in Queue` → system checks `Should notify user?` → `Notify user with sms/wsp` → `User visits service location` → `User completes appointment`.
- **Unregistered / Walk-in User**: Added directly to the queue by an `operator` (or `service provider` if operator is absent) using `name, gender, age, number`.

### C. Operator Journey (`operator` diagram)
- `home page` → `login page` → `Add user` (`name, gender, age, number`) → `User added to queue` → view `User's queue position`.

### D. Service Provider Journey (`service-provider` diagram)
- `home page` → `login page` → Check `user in queue?`:
  - **Yes**: `Wait for user` → `Complete appointment` → `Take notes (optional)`.
  - **No / Operator Absent**: Can `Add user` (`name, gender, age, number`) directly to the queue (`operator absent` fallback).
