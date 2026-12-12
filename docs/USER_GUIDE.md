# AKAA PHARMACY: User Guide

A plain guide to the whole system: what each app is for, what each page does, and how to do the everyday jobs.
It is written for the owner, staff, riders and customers. You do not need to be technical.

**Our address:** 39/33 Barrack Road, off Marian Road, by 13 Brigade, Akim Barracks, Calabar.

---

## 1. The big picture

AKAA PHARMACY has one system with four doors:

| Door | Who it is for | Where to find it |
|---|---|---|
| **Staff app** | The owner (administrator) and staff | the main address, `akaa-pharmacy.vercel.app` |
| **Courier app** | Riders and couriers | the same address, ending `/courier` |
| **Customer app (the shop)** | Customers | the same address, ending `/shop` |
| **Public website** | Anyone, signed in or not | the main address when nobody is signed in, or `/home` at any time |

Everything is stored in one place, so a sale made at the till, an order placed on a phone and a delivery on a motorbike all
show up for the people who need to see them.

**Two ideas to remember**

1. **There is one administrator** (the owner). Everyone else gets **duties**: the jobs the owner has allowed them to do.
   If you cannot see a page or button, it is because that duty has not been given to you. Ask the owner.
2. **The till keeps working without internet.** Sales are saved on the device and sent to the system by themselves when the
   connection returns. Things that need the system's agreement (paying, checking payments, delivery confirmation, chat) do need internet.

---

## 2. Getting started

### Signing in
1. Open the app and enter your **email** and **password**. Use the eye icon to check what you typed.
2. If it is your first time (or the owner has reset your password), you will be asked to choose a **new password**. Pick something long that only you know, and do not share it.
3. After a few wrong tries you are locked out for a short while. This protects your account. Wait and try again, or use **Forgot password**.

### Putting the app on your phone, tablet or computer
- **Android (Chrome):** open the app, tap the menu, then **Install app** (or tap the Install button if you see one).
- **iPhone or iPad (Safari):** tap **Share**, then **Add to Home Screen**. The app shows a small reminder about this.
  On iPhone, alerts when the app is closed only work once the app is on the Home Screen.
- **Computer (Chrome or Edge):** click the install icon at the right of the address bar.

Installed apps open full screen like any other app. The **Back** button (or swipe back) steps back one screen at a time.
On the customer and courier apps, pressing Back on the very first screen asks if you want to leave.

### Alerts when the app is closed
Tap the **bell** and switch on alerts. Allow notifications when asked. You will then be told about new orders, messages and
deliveries even if the app is closed. Signing out stops alerts reaching that device.

---

## 3. The staff app

The menu on the left (or the menu button on a phone) shows only the pages you are allowed to use. Press **Ctrl + K** on a computer to search for a page quickly.

### Today
- **Dashboard.** A summary of the day: today's sales (after refunds), what needs attention, and shortcuts.
- **Point of Sale (the till).** Where sales are made. See "Making a sale" below.
- **Orders.** Phone, online and pickup orders, from the moment they arrive until they are delivered or collected.
- **Chat.** Talk to colleagues and answer customers' questions.
- **Deliveries.** Every order sent out, with its delivery status. Assign a rider here.
- **Live tracking.** A map showing riders who are out on a delivery.

### Stock
- **Inventory.** Every product, its price, how much is in stock, nearest expiry date and batches. You can add or edit products and adjust a batch (with a reason).
- **Staff stock.** Stock given to individual staff members to sell. See "Giving stock to staff".
- **Receiving.** Record goods arriving from a supplier, then look them up later by date, invoice or supplier.
- **Wholesale & master stock.** Administrator-only view of buying cost, trade prices and total stock.
- **Wish List.** Products customers asked for that were out of stock or not stocked, so you can buy them next time.

### Money
- **Sales.** Every receipt. Open one to see the items, print it, return items, or void it. A sale that needs a second look is marked, and you can **Mark as reviewed** once you have checked it.
- **Cash-up.** Start a shift with the till float and close it by counting the drawer.
- **Expenses.** Record daily spending and review it by month or date range.
- **Customer credit.** Customers who are allowed to buy on credit: their limits, what they owe and repayments. You can change a limit here.
- **Financial ledger.** One searchable list of sales, payments, credit, expenses, refunds and rider commissions.

### People
- **Customers.** The customer records, and the customers who have app accounts or have asked for one.
- **Staff & duties.** The administrator creates staff accounts here, chooses a job title, and ticks the exact duties each person may do.

### Oversight
- **Reports.** Sales, staff performance, work shifts, stock performance, stock history, inventory, expiry list, low stock, out of stock, and a summary with profit. You only see the reports you have been given. Every report can be exported or printed.
- **Audit trail.** A written record of who did what and when. It cannot be edited.
- **Transaction flow audit.** Follow one order from the moment it was placed to payment, review, packing, delivery and feedback.

### System (administrator)
- **Website & adverts.** Choose what visitors see on the public welcome page: adverts and featured products.
- **Settings.** Business details printed on receipts, bank details shown to customers, default delivery fee, expiry warning and the stock rules.
- **System.** Server health, **Backup**, pausing the system and the activity log.

---

## 4. Everyday jobs, step by step

### Making a sale at the till
1. Open **Point of Sale**.
2. Search for a product, or scan its barcode, and tap it to add it. Change quantities as needed.
3. Choose or add the customer if you need to (needed for credit).
4. Choose how the customer pays: cash, bank transfer, card or credit. You can split a payment if the customer pays in two ways.
5. Complete the sale and print or share the receipt.
- Entering a **receipt book number** is optional unless the owner has made it compulsory.
- To serve another customer first, **put the sale on hold**, then bring it back later with **Resume** from the list of held sales.
- Without internet the sale is saved as "waiting to sync" and uploads by itself later.

### Returning goods or cancelling a sale
Open the sale in **Sales**. Choose **Return items** (the customer keeps the rest) or **Void sale** (the whole sale is cancelled). Say why.
Stock goes back and the amount is taken off the day's total automatically. Only people with the right duty see these buttons.

### Opening and closing the till (Cash-up)
Open **Cash-up** and start a shift with the float in the drawer. At the end of the day, close the shift by counting the money.
The system shows the difference between what it expected and what you counted.

### Receiving stock from a supplier
Open **Receiving**, add the supplier and invoice details, then each product with its batch number, expiry date and quantity.
If a batch number already exists, the quantity is added to it. It is never duplicated.

### Giving stock to staff
When the **stock rules** are on, staff sell only the stock allocated to them.
1. The administrator (or a person with the stock-custody duty) opens **Staff stock**, chooses the staff member and the items, and issues the stock.
2. The staff member opens **Staff stock**, checks the list and taps **Accept**. Until they accept, it is not theirs to sell.
3. If stock runs low or finishes, the owner is alerted automatically. The staff member can also ask for more.
4. Unsold stock can be returned to the main store. The owner can also recall it.

### Handling an online order
1. A customer places an order. It appears in **Orders** and you are alerted.
2. **Medicines that need a prescription** are always checked first by a pharmacist or the administrator. The uploaded prescription is private.
3. Once approved, the stock is reserved for a short time. The customer then pays by card inside the app, or by bank transfer.
4. **Bank transfers** are checked by a person with the payment-check duty, who confirms the money has really arrived.
5. Pack the order, then either hand it over for collection with the customer's **pickup code**, or assign a rider under **Deliveries**.
6. The customer sees a six-digit **delivery code** in their app. The rider asks for it at the door, which proves the right person received the parcel.

### Adding a product or loading your stock list
- One product: **Inventory**, then **Add product**.
- Many products: **Inventory**, then **Bulk import**. Download the template, fill it in (or map your own file's columns), check the preview, then import.
  Importing sets quantities to the numbers in the file, so importing the same file twice does not double the stock.

### Managing staff
1. Open **Staff & duties**, then **Add user**. Choose the name, email, job title and branch.
2. The system makes a **temporary password**. Give it to the person privately. They must choose their own at first sign-in.
3. Use **Duties** to tick or untick what that person may do. **Use role defaults** puts them back to the standard list for their title.
4. You can suspend a person (they are signed out everywhere at once), reset their password or remove them.
   Someone who has sales on record is closed rather than deleted, so the records are kept.

### Customer credit
Open **Customer credit** to see who is allowed to buy on credit, their limit and balance. Change a limit with **Edit credit limit**.
Record repayments as customers pay. You can print or export the list.

### Chat
Open **Chat**. Pick a conversation, type, and send. Customers who message from the shop appear here so you can answer them.

### Printing and exporting
Reports, the audit trail, the ledger, sales and the credit list all have **Export** (a spreadsheet file) and **Print**. The administrator can print or export everything.

---

## 5. The courier app (riders and couriers)

Sign in at the address ending `/courier` and install it to your phone.

- **Jobs.** Deliveries given to you. Open one to see the customer, address, phone number and any notes. Tap the map button for directions.
  Mark it **picked up** and later **delivered**.
- **Delivering.** Ask the customer for the **six-digit code** in their app, get their **signature**, and confirm. If it fails, say why.
- **Earnings.** Your deliveries and what you have earned.
- **Chat.** Talk to the office.

While a delivery is in progress the app shares your location so the pharmacy and customer can follow the rider.
Keep the app **open on screen** while riding. Phones stop sharing location from a web app that is minimised.

---

## 6. The customer app (the shop)

Customers open the address ending `/shop`, sign in, and can install it like an app.

- **Shop.** Browse or search medicines and health products. Tap one for details and add it to the cart. Prescription items are marked.
- **Cart.** Check items and quantities, choose **delivery** or **pick up**, and pay.
- **Orders.** Every order and where it is. Quantities can be changed until the pharmacy starts checking the order. Follow the rider on the map and see the delivery code. After delivery, rate the service.
- **Help.** Chat with the pharmacy, or call or email us.
- **Account.** Name, phone, saved addresses and saved items.

Paying: pay by card inside the app (confirmed automatically), or by bank transfer. For a transfer, send the transfer reference so the pharmacy can confirm it.
For prescription medicines, upload a clear photo or PDF of the prescription. A pharmacist will check it before anything is sent.

---

## 7. The public website

Anyone can read about us, see featured products and adverts, find our address and phone numbers, and open the online shop.
The administrator controls the adverts and featured products from **Website & adverts**.

---

## 8. Keeping the system safe

- **Passwords.** Use long, private passwords. Never share them. Change a password you have been given as soon as you can.
- **Sign out** on shared devices.
- **Backups (administrator).** Open **System**, then **Backup**. Download a backup **every week** and before any big change, and keep a second copy somewhere else (another computer or a flash drive).
  Set a password on the file. If you lose that password nobody can open the backup.
- **Pausing the system.** If you ever need everyone out (for example a stock count), the administrator can pause the system under **System**. The till keeps working on each device and nothing is lost.
- **Lost phone?** The administrator can sign someone out everywhere, or suspend their account, from **Staff & duties**.
- The **Audit trail** records who did what. Nobody can edit or delete it.

---

## 9. If something does not look right

| What you see | What to do |
|---|---|
| A page or button is missing | You may not have that duty. Ask the owner. |
| "Waiting to sync" beside a sale | There is no internet. Leave it; it will upload by itself. |
| Cannot sign in | Check your email and password, wait a few minutes if you are locked out, or use **Forgot password**. |
| Alerts not coming through | Check the bell: alerts must be switched on and allowed in your phone's settings. On iPhone, add the app to the Home Screen first. |
| A customer's payment is stuck | Open the order. Card payments confirm by themselves; bank transfers need a person to confirm them. |
| The app looks out of date | Close it fully and open it again. It updates itself. |

---

## 10. Words used in this guide

- **Duty:** one job a person is allowed to do, such as taking payments or receiving stock.
- **Job title:** a ready-made set of duties, such as Cashier or Pharmacist. The owner can adjust it for each person.
- **Batch:** one delivery of a product with its own batch number and expiry date.
- **Allocation:** stock the owner has handed to a staff member to sell.
- **Float:** the cash placed in the till drawer at the start of a shift.
- **Void:** cancel a whole sale. **Return:** take back some items from a sale.
- **Audit trail:** the permanent record of who did what.
