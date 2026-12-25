import { Toaster as Sonner, type ToasterProps } from "sonner";
import { useUi } from "@/lib/store";

/** Short confirmations at the bottom of the window. Follows the app's light or dark setting. */
const Toaster = (props: ToasterProps) => {
  const theme = useUi((s) => s.theme);
  return <Sonner theme={theme} position="bottom-right" className="toaster group" {...props} />;
};

export { Toaster };
