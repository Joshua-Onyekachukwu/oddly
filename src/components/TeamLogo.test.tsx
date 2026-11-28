/**
 * @jest-environment jsdom
 */
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { TeamLogo } from "./TeamLogo";
import { LeagueLogo } from "./LeagueLogo";

describe("TeamLogo", () => {
  it("renders an img when logoUrl is provided", () => {
    render(<TeamLogo name="Arsenal" logoUrl="https://media.api-sports.io/football/teams/42.png" size={32} />);
    const img = screen.getByAltText("Arsenal") as HTMLImageElement;
    expect(img).toBeTruthy();
    expect(img.getAttribute("src")).toContain("api-sports.io");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  it("falls back to initials when logoUrl is null", () => {
    render(<TeamLogo name="Arsenal FC" logoUrl={null} size={32} />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("AF")).toBeTruthy();
  });

  it("falls back to initials when the image fails to load", () => {
    render(<TeamLogo name="Arsenal" logoUrl="https://example.com/broken.png" size={32} />);
    fireEvent.error(screen.getByAltText("Arsenal"));
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("AR")).toBeTruthy();
  });
});

describe("LeagueLogo", () => {
  it("renders an img when logoUrl is provided", () => {
    render(<LeagueLogo name="Premier League" logoUrl="https://media.api-sports.io/football/leagues/39.png" />);
    expect(screen.getByAltText("Premier League")).toBeTruthy();
  });

  it("falls back to a trophy icon when logoUrl is missing", () => {
    const { container } = render(<LeagueLogo name="NPFL" logoUrl={null} />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(container.querySelector(".ri-trophy-line")).toBeTruthy();
  });
});
