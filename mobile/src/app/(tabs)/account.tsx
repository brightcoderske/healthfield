import { useRouter } from "expo-router";
import { ScrollView, StyleSheet } from "react-native";
import { SignIn } from "@/components/sign-in";
import { Button, LinkButton, Loading } from "@/components/ui";
import { SITE_URL } from "@/lib/api";
import { useSession } from "@/lib/session";

export default function Account() {
  const { loading, token, signOut } = useSession();
  const router = useRouter();
  if (loading) return <Loading />;
  if (!token) return <SignIn />;
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Button title="My orders" onPress={() => router.navigate("/orders")} />
      <Button quiet title="Send a prescription" onPress={() => router.push("/prescription/send")} />
      <LinkButton title="Contact us" url={`${SITE_URL}/contact`} />
      <LinkButton title="Privacy policy" url={`${SITE_URL}/privacy-policy`} />
      <Button quiet title="Sign out" onPress={() => { void signOut(); }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({ page: { padding: 16, gap: 12 } });
