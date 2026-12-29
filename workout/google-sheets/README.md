# Sync Workout Log with a Google Sheet

The app can keep a copy of every workout in a Google Sheet that you own. Your workouts are then backed up, look the same on every phone, and can be viewed or edited as a spreadsheet.

Setup takes about 10 minutes and is done once.

## 1. Make the sheet and add the script

1. Create a new Google Sheet (go to [sheets.new](https://sheets.new)) and name it, for example, *Workout Log*.
2. In the sheet, open **Extensions → Apps Script**.
3. Delete the code that is there, and paste in everything from [`Code.gs`](Code.gs).
4. Near the top, change `'change-me'` in this line to a password of your own:
   ```js
   const PASSWORD = 'change-me';
   ```
5. Click the **Save** icon.

## 2. Publish it as a web app

1. Click **Deploy → New deployment**.
2. Next to *Select type*, click the gear and choose **Web app**.
3. Set **Execute as** to **Me** and **Who has access** to **Anyone**, then click **Deploy**.
4. Google asks you to allow access. Choose your account. You will see *Google hasn’t verified this app*, because it is your own script. Click **Advanced → Go to … (unsafe)**, then **Allow**.
5. Copy the **Web app URL**. It starts with `https://script.google.com/macros/s/` and ends with `/exec`.

## 3. Connect the app

1. In the app, open **Plans** and scroll to **Google Sheet sync**.
2. Paste the web app link, type your password and tap **Connect**.

If the sheet is empty, the workouts on your phone are copied into it. If it already has workouts (for example, when you connect a second phone), the phone loads them from the sheet.

The sheet gets three tabs:

| Tab | What it holds |
| --- | --- |
| **Log** | One row per set: date, workout, exercise, set number, kg, reps or seconds |
| **Plans** | The exercises in each workout plan, their rep range and weight step |
| **Settings** | The rest timer length |

## Moving your workouts from the Claude version

1. In the Claude version, open **Plans** and tap **Export backup**.
2. In this app, tap **Import backup** and choose that file.
3. Connect the sheet. If you are already connected, importing replaces what is in the sheet.

## Editing the sheet

- You can change dates, weights, reps and names in the **Log** and **Plans** tabs, and delete rows.
- To add a set by hand, fill in **Date**, **Workout**, **Exercise**, **Set**, and **kg** and **Reps** (or **Seconds**). Leave the ID columns empty: they are filled in on the next sync. A new exercise or workout name is added to **Plans**.
- Don't edit the ID columns.
- The app picks up your edits the next time you open it, or when you tap **Sync now**.

## Good to know

- **Offline**: the app saves on the phone first. Changes made without a connection are sent the next time you are online. The status at the top of the Train screen shows how many are waiting.
- **Privacy**: anyone who has both the link and the password can read and change your workouts. Keep both to yourself. The password is visible to anyone who can edit the sheet.
- **Changing the script later**: after editing the code, open **Deploy → Manage deployments**, click the pencil, set **Version** to **New version** and click **Deploy**. The link stays the same.
- **If something goes wrong**, the app shows the reason under **Google Sheet sync**. The most common causes are a password that doesn't match the script, or a deployment whose access is not set to **Anyone**.
