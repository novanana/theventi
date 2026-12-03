import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "더벤티 스케줄",
    short_name: "스케줄",
    description: "사장님과 직원이 함께 보는 근무 스케줄과 인건비",
    start_url: "/",
    display: "standalone",
    background_color: "#f8f6fd",
    theme_color: "#7b5fc7",
    lang: "ko",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
