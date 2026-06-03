import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fetchRobots, fetchUrdf } from "../api";
import { App } from "../App";

vi.mock("../api", () => ({
  fetchRobots: vi.fn(),
  fetchUrdf: vi.fn(),
}));

// Viewer3D pulls in three.js/WebGL which jsdom cannot run; stub it.
vi.mock("../Viewer3D", () => ({
  Viewer3D: ({ urdfXml }: { urdfXml: string }) => (
    <div data-testid="viewer">{urdfXml.length} chars</div>
  ),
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

  it("loads the viewer when a robot is selected", async () => {
    vi.mocked(fetchRobots).mockResolvedValue([
      { id: "ur3", display_name: "UR3", category: "universal_robots" },
    ]);
    vi.mocked(fetchUrdf).mockResolvedValue({
      urdf_xml: "<robot/>",
      mesh_base: "/meshes",
      missing_packages: [],
    });

    render(<App />);
    await waitFor(() => expect(screen.getByText("UR3")).toBeInTheDocument());

    fireEvent.click(screen.getByText("UR3"));

    await waitFor(() => {
      expect(screen.getByTestId("viewer")).toBeInTheDocument();
    });
    expect(fetchUrdf).toHaveBeenCalledWith("ur3");
  });
});
