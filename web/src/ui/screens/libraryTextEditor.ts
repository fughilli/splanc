import { Button, Sheet, toast } from "../kit";
import { isImeComposing } from "../kit/keyboard";

export function openLibraryTextEditor(
  title: string,
  label: string,
  value: string,
  save: (value: string) => Promise<void>,
): void {
  const sheet = Sheet(title);
  sheet.body.className = "sheet-form library-text-editor";
  const field = document.createElement("label");
  field.className = "k-field";
  const caption = document.createElement("span");
  caption.className = "k-field-label";
  caption.textContent = label;

  const input = document.createElement("input");
  input.value = value;
  input.enterKeyHint = "done";
  field.append(caption, input);

  const button = Button({ label: "Save", block: true, onClick: () => void commit() });
  async function commit(): Promise<void> {
    button.disabled = true;
    try {
      await save(input.value.trim());
      sheet.close();
    } catch {
      button.disabled = false;
      toast("Couldn’t save the change. Try again.", { error: true });
    }
  }
  input.addEventListener("keydown", (event) => {
    if (isImeComposing(event)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      button.click();
    } else if (event.key === "Escape") {
      event.preventDefault();
      sheet.close();
    }
  });
  sheet.body.append(field, button);
  // Choosing Rename, Description, or Tags is already an explicit edit action.
  input.focus({ preventScroll: true });
}
