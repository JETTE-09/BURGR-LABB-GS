# BURGR LABB — POS + ERP PWA foundation

This is the fresh, tablet-first frontend foundation for BURGR LABB. It includes:
- Installable PWA manifest and service worker
- Responsive tablet/desktop/mobile layout
- Gold luxury light theme and space-inspired dark theme
- Exactly six approved business categories and their supplied sub-areas
- No demo transactions, fake inventory, test modules, or sample business records

## Requirements
- Node.js 20 or newer
- npm
- A free code editor such as VS Code

## Run locally
```bash
npm install
npm run dev
```
Vite will print a local development URL.

## Create a production build
```bash
npm run build
npm run preview
```
The production files are created in `dist/`.

## PWA installation
Deploy the built site to an HTTPS host. Open it in a supported browser on the tablet and use the browser's Install app / Add to Home Screen option. Browser support and wording vary by device.

## Deployment direction
The intended no-card route is Firebase Hosting on the Firebase Spark plan, subject to its published free quotas. Keep the Firebase project on Spark; do not link a Cloud Billing account or enable paid-only services. Firebase project creation, authentication settings, and deployment authorization must be completed by the project owner in their own Google account.

## Important current boundary
This is the application shell and PWA foundation, not a live transactional POS/ERP yet. Database schemas, secure authentication rules, live order flows, inventory deductions, accounting logic, payroll, hardware integrations, and multi-device synchronization have deliberately not been invented or enabled. They must be implemented in the approved categories before the system is used for real business operations.

## Firebase Hosting setup (when ready)
1. Create a new Firebase project for BURGR LABB.
2. Select the no-cost Spark plan and do not add billing.
3. Enable Firebase Hosting.
4. Install Firebase CLI and sign in:
   ```bash
   npm install -g firebase-tools
   firebase login
   ```
5. From this project folder:
   ```bash
   firebase init hosting
   ```
   Select the new project, use `dist` as the public directory, configure as a single-page app, and do not overwrite the existing source files.
6. Build and deploy:
   ```bash
   npm run build
   firebase deploy --only hosting
   ```

Firebase Spark quotas apply. If a quota is exceeded, affected services can be unavailable until the quota resets. Do not switch to Blaze if a payment card is not acceptable.
