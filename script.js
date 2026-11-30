const toggleButton = document.querySelector("#toggle-note");
const projectNote = document.querySelector("#project-note");
const interactionStatus = document.querySelector("#interaction-status");

function setNoteVisible(isVisible) {
  projectNote.hidden = !isVisible;
  toggleButton.setAttribute("aria-expanded", String(isVisible));
  toggleButton.textContent = isVisible ? "Hide project note" : "Show project note";
  interactionStatus.textContent = isVisible
    ? "The project note is visible."
    : "The project note is hidden.";
}

toggleButton.addEventListener("click", () => {
  setNoteVisible(projectNote.hidden);
});
