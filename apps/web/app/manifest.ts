import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "더벤티 스케줄",
    short_name: "스케줄",
    description: "사장님과 직원이 함께 보는 근무 스케줄과 인건비",
    start_url: "/",
    display: "standalone",
    background_color: "#f7f6f3",
    theme_color: "#b4572e",
    lang: "ko",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
