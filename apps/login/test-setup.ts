import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Testing Library only unmounts automatically when the test globals are enabled.
// Without this, rendered components leak into the next test.
afterEach(cleanup);
