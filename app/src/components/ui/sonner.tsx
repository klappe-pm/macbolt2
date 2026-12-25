import { Toaster as Sonner, type ToasterProps } from "sonner";
import { useUi } from "@/lib/store";

/**
 * Short confirmations at the bottom of the window. Follows the app's light or dark setting.
 * Every toast can be closed by hand; a failure stays until it is.
 */
const Toaster = (props: ToasterProps) => {
  const theme = useUi((s) => s.theme);
  return <Sonner theme={theme} position="bottom-right" closeButton className="toaster group" {...props} />;
};

export { Toaster };
