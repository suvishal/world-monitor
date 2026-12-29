# Incidents

Copy the template for each one, newest first.

## 2026-12-29: readings went stale for hours

- **Impact:** From about 10:30 am IST every reading was marked stale, and the home page showed only "No fresh readings right now".
- **Cause:** GitHub started one scheduled run (8:27 am) in about 20 hours. We do not know why it skipped the rest.
- **Fix:** A manual run.
- **Prevention:** Four chances an hour instead of one, and the collector skips when readings are fresh. The home page now shows the last readings in grey, with their age. Not yet proven: watch whether scheduled runs become regular.

## Template

### YYYY-MM-DD: short title

- **Impact:** What did visitors see, and for how long?
- **Cause:** What went wrong, and why?
- **Fix:** What brought the service back?
- **Prevention:** What will stop it happening again, or help us notice sooner?
