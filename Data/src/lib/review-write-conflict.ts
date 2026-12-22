export class ReviewWriteConflict extends Error {
  constructor() {
    super(
      "Another tab changed the saved library. This tab has not overwritten it. Export this tab's unsaved reviews before reloading.",
    );
    this.name = "ReviewWriteConflict";
  }
}
