import { fmt } from "@/components/bolt";

/** The component-control screens' paths, shared by the screens and the datasets. */
export const CONTROL = "/components/control";
export const controlProjectTo = (name: string) => `${CONTROL}/projects/${fmt.enc(name)}`;
export const controlComponentTo = (name: string) => `${CONTROL}/shared/${fmt.enc(name)}`;
