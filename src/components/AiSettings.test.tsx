import { invoke } from "@tauri-apps/api/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AiSettings } from "./AiSettings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const tools = [
  { id: "claude", label: "Claude", installed: false, models: [{ id: "", label: "Default", efforts: [] }, { id: "opus", label: "Opus", efforts: ["low"] }] },
  { id: "codex", label: "ChatGPT (Codex)", installed: true, models: [{ id: "", label: "Default", efforts: ["low"] }, { id: "gpt-x", label: "GPT-X", efforts: ["low", "ultra"] }] },
];
let send: () => Promise<unknown>;

beforeEach(() => {
  send = async () => ({ text: "接続できました。", elapsedMs: 1200 });
  vi.mocked(invoke).mockReset().mockImplementation(async (command) => {
    if (command === "list_ai_tools") return tools;
    if (command === "send_ai_test") return send();
    if (command === "reader_ai_options")
      return { model: "", effort: "low", before: 10, after: 2, language: "en", sections: ["context", "grammar"], notes: "", quiz_questions: 5, quiz_offer: true };
    return null;
  });
});

it("sends the test prompt with the selected tool and model", async () => {
  render(<AiSettings language="en" />);
  await screen.findAllByRole("option", { name: "GPT-X" });
  expect(screen.getAllByLabelText("Tool")[0]).toHaveValue("codex");
  fireEvent.change(screen.getAllByLabelText("Model")[0], { target: { value: "gpt-x" } });
  expect(invoke).toHaveBeenCalledWith("set_app_setting", { key: "ai_model_codex", value: "gpt-x" });
  fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
  expect(await screen.findByRole("status")).toHaveTextContent("接続できました。");
  expect(invoke).toHaveBeenCalledWith("send_ai_test", { tool: "codex", model: "gpt-x", effort: "" });
});

it("offers and sends only effort levels the chosen model supports", async () => {
  render(<AiSettings language="en" />);
  await screen.findAllByRole("option", { name: "GPT-X" });
  expect(screen.queryByRole("option", { name: "Ultra" })).not.toBeInTheDocument();
  fireEvent.change(screen.getAllByLabelText("Model")[0], { target: { value: "gpt-x" } });
  fireEvent.change(screen.getAllByLabelText("Effort")[0], { target: { value: "ultra" } });
  expect(invoke).toHaveBeenCalledWith("set_app_setting", { key: "ai_effort_codex", value: "ultra" });
  fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
  await screen.findByRole("status");
  expect(invoke).toHaveBeenCalledWith("send_ai_test", { tool: "codex", model: "gpt-x", effort: "ultra" });
  fireEvent.change(screen.getAllByLabelText("Model")[0], { target: { value: "" } });
  expect(screen.getAllByLabelText("Effort")[0]).toHaveValue("");
});

it("explains setup instead of sending when a tool is missing", async () => {
  render(<AiSettings language="en" />);
  await screen.findAllByRole("option", { name: "GPT-X" });
  fireEvent.change(screen.getAllByLabelText("Tool")[0], { target: { value: "claude" } });
  expect(screen.getByRole("button", { name: "Send test prompt" })).toBeDisabled();
  expect(screen.getByText(/claude\.ai\/install\.ps1/)).toBeVisible();
  expect(screen.getAllByRole("option", { name: "Opus" })[0]).toBeInTheDocument();
});

it("saves the most words in a Full report", async () => {
  render(<AiSettings language="en" />);
  const limit = screen.getByLabelText("Most words in a Full report");
  await waitFor(() => expect(limit).toHaveValue("300"));
  fireEvent.change(limit, { target: { value: "150" } });
  expect(limit).toHaveValue("150");
  expect(invoke).toHaveBeenCalledWith("set_app_setting", { key: "ai_vocabulary_limit", value: "150" });
});

it("shows failures and allows another try", async () => {
  send = () => Promise.reject("usage limit reached");
  render(<AiSettings language="en" />);
  await screen.findAllByRole("option", { name: "GPT-X" });
  fireEvent.click(screen.getByRole("button", { name: "Send test prompt" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("usage limit reached");
  expect(screen.getByRole("button", { name: "Send test prompt" })).toBeEnabled();
});

it("keeps the reader's choices apart from those for reports", async () => {
  render(<AiSettings language="en" />);
  await screen.findAllByRole("option", { name: "GPT-X" });
  expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "list_ai_tools")).toHaveLength(1);
  const saved = (key: string, value: string) => expect(invoke).toHaveBeenCalledWith("set_app_setting", { key, value });
  const effort = screen.getAllByLabelText("Effort")[1];
  expect(effort).toHaveValue("low");
  fireEvent.change(screen.getAllByLabelText("Tool")[1], { target: { value: "claude" } });
  saved("ai_reader_tool", "claude");
  expect(screen.getAllByLabelText("Tool")[0]).toHaveValue("codex");
  // This model has no effort levels, so the saved one must go too.
  fireEvent.change(screen.getAllByLabelText("Model")[1], { target: { value: "" } });
  saved("ai_reader_effort_claude", "");
  fireEvent.change(await screen.findByLabelText("Sentences before"), { target: { value: "20" } });
  saved("ai_reader_before", "20");
  fireEvent.click(screen.getByLabelText("Grammar"));
  saved("ai_reader_sections", "context");
  fireEvent.change(screen.getByLabelText(/Your level/), { target: { value: "N2" } });
  saved("ai_reader_notes", "N2");
  fireEvent.change(screen.getByLabelText("Questions in a quiz"), { target: { value: "8" } });
  saved("ai_reader_quiz_questions", "8");
  fireEvent.click(screen.getByLabelText(/Offer a quiz when a chapter ends/));
  saved("ai_reader_quiz_offer", "false");
});
