import { CaptionApp } from "@/components/minutes/caption-app";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: CaptionApp,
});
