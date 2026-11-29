# ResilioLog — End-to-End Testing Flow

Manual verification checklist for testing the live PWA (`https://resiliolog.netlify.app/`) across **Field Volunteer**, **Logistics Courier**, and **Command Center** roles in both **Online** and **100% Offline** conditions.

---

## 1. Login & PWA Installation (HTTPS)
1. Open `https://resiliolog.netlify.app/` in **Chrome** (Android or Desktop) or **Safari** (iOS).
2. Verify the Login screen displays:
   - Unified ResilioLog brand mark (`R` + emerald convergence beacon).
   - `ID | EN` language toggle (defaults to `EN`).
   - Officer/Post ID + Access PIN form and **Sign In** button.
   - 5 Prototype Quick Access buttons: `Posko A-04`, `Posko B-07`, `Posko C-02`, `Logistics Courier — Fleet #04`, and `Command Center`.
3. Click **Install App (Add to Home Screen)** (or the browser's install icon in the address bar) and confirm installation.
4. Launch the installed app in standalone mode.

---

## 2. Field Volunteer Flow (`Posko C-02` — Offline & Bounded Counter)
1. On the Login screen, click **Field Volunteer — Posko C-02**.
2. Verify the header shows `FORWARD POST POSKO-C02` with no debug/node clutter.
3. Select **Obat Trauma Kit B** and switch to **`- Issue`**.
4. Set quantity to `3` and click **Save Offline Record**:
   - Stock decreases (`9 Set` → `6 Set`) and Remaining Quota decreases (`4 / 30` → `1 / 30`).
5. Try issuing `5` (more than remaining local rights `1`):
   - Action is blocked (`INSUFFICIENT_RIGHTS`), and the **Emergency Quota Override** prompt appears.
6. Click **Emergency Quota Override**, enter a reason (at least 3 characters, e.g., `"Urgent triage at West Slope"`), and submit:
   - Record is saved and flagged for Command Center audit.
7. Open the **History** tab and verify each entry shows the **date + timestamp** (e.g., `29 Nov, 14:50`).

---

## 3. Online Auto-Sync (`Posko C-02` ↔ `Command Center`)
1. Open `https://resiliolog.netlify.app/` on a second device (or another browser window) while connected to the internet, and click **Enter as Command Center**.
2. On the **Map & Stock** tab, click the **Posko C-02** pin:
   - Verify **Obat Trauma Kit B** stock and quota match the volunteer screen (`6 Set`, `1 / 30`).
3. Open **CvRDT Convergence Log**:
   - Verify the `Time` column displays the exact date and timestamp alongside the Lamport `Tag`.
4. Open **Urgent Actions** on the right:
   - Verify the live **Emergency Override** appears and click **Ratify Override Quota**.

---

## 4. Offline Multi-Post & Multi-Item Courier Dispatch (`RLD1:` → `RL1|`)
1. Turn **OFF** Wi-Fi / Mobile Data on the Volunteer & Courier devices (or keep offline after initial load).
2. In **Command Center → Courier Fleet**, build a multi-stop manifest:
   - Select `KURIR-04`, destination `Posko A-04`, commodity `Paket Sembako`, qty `50` → click **`+ Add to Manifest`**.
   - Change destination to `Posko C-02`, commodity `Air Bersih 19L`, qty `30` → click **`+ Add to Manifest`**.
   - Click **Assign & Generate Dispatch QR** → an `RLD1:` Dispatch QR appears.
3. On the Courier device, log in as **Logistics Courier — Fleet #04** (`KURIR-04`):
   - Click **Scan QR from Post** (or paste the `RLD1:` code into the manual input).
   - Verify both stops (`Posko A-04` and `Posko C-02`) appear under **Active Delivery Tasks**.
4. When arriving at `Posko C-02`, click **Confirm Arrival & Handover QR** on the `Posko C-02` stop:
   - The Courier's `RL1` Relay QR opens with `+30 Air Bersih 19L` recorded in CRDT.
5. On the `Posko C-02` device, open **P2P Sync → Scan Peer QR (Camera)** and scan the Courier's screen:
   - Verify `Posko C-02` stock increases by `+30 Air Bersih 19L` with zero internet connectivity.
   - Scanning the same QR again is idempotent (no double-counting).

---

## 5. Automated Verification Commands (Local)
```powershell
pnpm typecheck
pnpm test
pnpm --filter @resiliolog/app build
```
Expected: `0` TypeScript errors, `66/66` tests passing (`crdt-core` 44, `sync` 15, `app` 7), and clean Vite production bundle in `packages/app/dist`.
