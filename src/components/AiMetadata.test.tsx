import { invoke } from "@tauri-apps/api/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AiMetadata, type CurrentMetadata, type SuggestedMetadata } from "./AiMetadata";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const none = { title: null, creator: null, seriesName: null, volumeLabel: null };
const current: CurrentMetadata = {
  effective: { title: "1", creator: "山田 灯", seriesName: "", volumeLabel: "" },
  corrected: none,
  accepted: none,
};
const suggested: SuggestedMetadata = { title: "灯台の夏 1", author: "山田 灯", series: "灯台の夏", volume: "1", type: "single", confidence: "high", note: "From the title page." };
const onChanged = vi.fn();
const show = (values = current, suggestion: SuggestedMetadata | null = suggested) =>
  render(<AiMetadata bookId={4} reportId={9} suggested={suggestion} current={values} busy={false} onChanged={onChanged} onError={vi.fn()} />);
let conflicts: string[];

beforeEach(() => {
  conflicts = [];
  onChanged.mockReset();
  vi.mocked(invoke).mockReset().mockImplementation(async (command) => (command === "ai_volume_conflicts" ? conflicts : null));
});

it("saves only the ticked changes and only after a click", async () => {
  conflicts = ["灯台の夏 第1巻"];
  show();
  expect(screen.queryByText(/^Author now:/)).not.toBeInTheDocument();
  expect(screen.getByText("Title now: 1")).toBeInTheDocument();
  expect(screen.getByText("Suggested: 灯台の夏 1")).toBeInTheDocument();
  expect(await screen.findByText(/Already volume 1 of this series: 灯台の夏 第1巻/)).toBeInTheDocument();
  expect(invoke).not.toHaveBeenCalledWith("accept_ai_metadata", expect.anything());
  fireEvent.click(screen.getByLabelText("Use suggested title"));
  fireEvent.click(screen.getByRole("button", { name: "Use selected" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(invoke).toHaveBeenCalledWith("accept_ai_metadata", { reportId: 9, fields: ["seriesName", "volumeLabel"] });
});

it("keeps user corrections and preselects nothing when the AI is unsure", () => {
  show({ ...current, corrected: { ...none, title: "1" } }, { ...suggested, confidence: "low" });
  expect(screen.getByLabelText("Use suggested title")).toBeDisabled();
  expect(screen.getByText("Your own correction is kept.")).toBeInTheDocument();
  expect(screen.getByLabelText("Use suggested series")).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Use selected" })).toBeDisabled();
});

it("can undo accepted details and explains older reports", async () => {
  show({ ...current, accepted: { ...none, title: "1" } }, null);
  expect(screen.getByText(/Analyze again to get them/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Undo AI details" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(invoke).toHaveBeenCalledWith("undo_ai_metadata", { bookId: 4 });
});
