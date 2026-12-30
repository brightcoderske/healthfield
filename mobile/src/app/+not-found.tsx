import { useRouter } from "expo-router";
import { Notice } from "@/components/ui";

export default function NotFound() {
  const router = useRouter();
  return <Notice title="This page does not exist" action="Go to the shop" onPress={() => router.replace("/")} />;
}
