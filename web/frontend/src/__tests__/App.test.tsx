import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fetchRobots } from "../api";
import { App } from "../App";

vi.mock("../api", () => ({
  fetchRobots: vi.fn(),
}));

describe("App", () => {
  it("renders the robot list from the API", async () => {
    vi.mocked(fetchRobots).mockResolvedValue([
      { id: "ur3", display_name: "UR3", category: "universal_robots" },
      { id: "ur5", display_name: "UR5", category: "universal_robots" },
    ]);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("UR3")).toBeInTheDocument();
    });
    expect(screen.getByText("2 robots")).toBeInTheDocument();
  });
});
