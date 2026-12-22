# Known issues in Minutes 3.0.1

**Two limitations remain open.** The release owner waived the timer and large-library recovery checks for 3.0.1. We skipped further runs. The earlier measurements still stand. Both studies used synthetic data on Windows, so they cannot predict how your computer or a real meeting will behave.

## Updates may lag when the browser is under load

**What to do.** Check the most recent saved words and any gaps in the transcript. If saving falls behind, choose **Pause all** and keep the tab open. If Minutes offers **Save pending JSON**, download it before closing the tab and keep that readable file private. See [steps for incomplete saves](SUPPORT.md#if-a-save-looks-incomplete).

In a test with a static page and simulated 4× CPU slowdown, Minutes delivered 70.72% of the expected timer callbacks on average. None of six runs reached the 90% target. The browser alone averaged 74.95%. This test measures timer delivery. It cannot tell us how many words were saved or which component caused the slowdown.

## Restoring a large library can use substantial memory

**What to do.** Keep the original profile and encrypted backup. Restore a copy in a separate profile before replacing anything. If the full selection is refused, try a smaller selection. Check meeting counts, the last saved words, project links and attachments after reopening. See [backup and rollback](docs/INSTALL.md#back-up-update-and-roll-back).

A companion recovery test covered 32 meetings with 31 turns each in two saved views, or 1,984 total turn positions. The Windows test process tree peaked at **3,815.86 MiB of committed memory**. That exceeded the 3,072 MiB engineering target and the 3,468 MiB threshold for running another trial. It stayed below the 4,096 MiB hard limit. Two earlier recovery trials exceeded that limit. One browser renderer crashed during a retry.

The original 64 entries remained intact. Minutes declined to open all 32 meetings for editing in that test. A selection of 24 meetings with 744 turns restored and reopened correctly. That result applies to this sample. The full selection still needs verification.

**A single encrypted project passed its separate recovery test.** A project file and a full library backup cover different records. Keep both when you need both kinds of recovery.
