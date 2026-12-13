# AVIRAJ COUNTER — Free UPI QR + Cash + Document Print System

Standalone QR document printing and payment counter for **AVIRAJ GYAN SETU** (`ज्ञान • सेवा • सफलता | One Stop Solution`), kept completely separate from the live `avirajgyansetu.com` billing website.

## Core Features
- **100% Free Payment Workflow:** Static Business UPI QR + customer payment screenshot upload + manual Admin verification (`VERIFY PAYMENT & PRINT`) + one-click Cash (`RECEIVED CASH & PRINT`). Zero paid payment gateways.
- **Server-Side A4 PDF Generation & Billing:** Automatic PDF page counting, JPG/PNG conversion with EXIF orientation support, **Aadhaar Front + Back on 1 A4 sheet** (aspect-ratio preserved, zero cropping, charged as 1 sheet = ₹10/copy), and Admin Front/Back swap before printing.
- **Private Storage & Security:** Isolated non-public folders for `print_docs`, `payment_proofs`, and `business_qr`; magic-byte file signature checks; 120-second signed preview URLs; customer order token isolation; atomic `UNIQUE(order_id)` print-job locks; full audit log.
- **Windows 10 Local Print Agent:** Outbound-polling Python agent for **Brother DCP-B7640DWB (USB & Wi-Fi)** via SumatraPDF + Windows Print Spooler verification.

---

## 1. Local Development & Full-Stack Run (Node.js + Express + SQLite)
```bash
npm install
cp .env.example .env
# Optional: set ADMIN_PASSWORD and PRINT_AGENT_TOKEN in .env
npm run dev
```
Open `http://localhost:3000`.
- **First-Time Admin Setup:** Click **Admin Login** in the top bar. If `ADMIN_PASSWORD` is not set in `.env`, the app lets you create your Admin password once (stored securely with `scrypt` hashing).
- Configure your **Business UPI ID**, upload your **official static Business UPI QR image**, and verify the **₹10/sheet** rate inside **Admin Dashboard → Settings & UPI QR**.

---

## 2. Deployment on StableServer Enhance (`counter.avirajgyansetu.com`)

**IMPORTANT:** Never modify `avirajgyansetu.com`'s existing website files, root `@` DNS, `www`, `MX`, `SPF`, `DKIM`, `DMARC`, or nameservers.

### Option A — StableServer Enhance with Node.js Enabled
1. In **Enhance Control Panel**, go to **Websites → Add Website** and create a **separate website** for `counter.avirajgyansetu.com`.
2. Build the frontend:
   ```bash
   npm install
   npm run build
   ```
3. Upload the project to `counter.avirajgyansetu.com` (excluding `node_modules/`, `private_data/`, `private_storage/`).
4. Under **Developer tools → Node.js**, set:
   - Start command: `NODE_ENV=production node --import tsx server.ts` (or `npm run start`)
   - Environment variables: `ADMIN_PASSWORD`, `PRINT_AGENT_TOKEN`, `AVIRAJ_DATA_DIR`, `AVIRAJ_STORAGE_DIR` (pointing outside `public_html`).
5. **DNS Setup (Zero impact on live website):** Add ONLY one record in your DNS zone:
   - `Type: A` | `Name: counter` | `Value: <Enhance Website IP>`
6. Enable automatic **Let's Encrypt SSL** for `counter.avirajgyansetu.com`.

### Option B — If Node.js is Unavailable on Your StableServer Plan
1. Apply `supabase/migrations/202612130001_aviraj_counter_init.sql` in a dedicated free Supabase project.
2. Deploy the static `dist/` build to a separate `counter.avirajgyansetu.com` website in Enhance.

---

## 3. Windows 10 Local Print Agent Setup (Brother DCP-B7640DWB)
1. Install Brother DCP-B7640DWB driver (USB or Wi-Fi TCP/IP) on your shop Windows 10 PC and confirm its exact name in **Devices and Printers** (`Brother DCP-B7640DWB`).
2. Install [SumatraPDF](https://www.sumatrapdfreader.org/download-free-pdf-viewer) at `C:\Program Files\SumatraPDF\SumatraPDF.exe`.
3. Open Command Prompt inside `print-agent/`:
   ```bat
   pip install -r requirements.txt
   copy .env.example .env
   ```
4. Edit `print-agent/.env`:
   - `AVIRAJ_AGENT_API_URL=https://counter.avirajgyansetu.com/api/agent`
   - `PRINT_AGENT_TOKEN=<exact same secret set on the server>`
5. Double-click `start_agent.bat` (or add a shortcut to Windows Startup). No inbound firewall ports are required on the shop PC.
