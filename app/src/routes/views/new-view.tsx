import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ActionButton, FieldTable, Page, Section, useCall, type ActionDef } from "@/components/bolt";
import { Input } from "@/components/ui/input";
import { viewTo, type SaveAnswer, type ViewsList } from "./types";

/** `/views/new`: a name and a line about it, then an empty view to add panels to. */
export function NewView() {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const list = useCall<ViewsList>("views.list", {}, { staleTime: 30_000 });
  const trimmed = name.trim();
  const taken = (list.data?.views ?? []).some((v) => !v.builtIn && v.name.toLowerCase() === trimmed.toLowerCase());
  const create: ActionDef = {
    label: "Create view",
    kind: "change",
    cmd: "views.save",
    args: { view: { id: "", name: trimmed, about: about.trim(), rows: [], created: "", updated: "" } },
    tone: "primary",
    disabled: !trimmed || taken,
    reason: !trimmed ? "Give the view a name first." : `There is already a view named ${trimmed}.`,
  };
  return (
    <Page title="New view" sub="A page of panels you put together from anything MacBolt reads." crumbs={[{ to: "/views", label: "Views" }]}>
      <Section title="About this view">
        <FieldTable
          rows={[
            { field: "Name", value: <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" placeholder="Shop at a glance" maxLength={120} autoFocus className="max-w-md font-normal" /> },
            { field: "About", value: <Input value={about} onChange={(e) => setAbout(e.target.value)} aria-label="About" placeholder="One line on what it is for" className="max-w-md font-normal" /> },
          ]}
        />
        <div className="px-4 py-3">
          <ActionButton
            action={create}
            size="sm"
            onDone={(r) => {
              const saved = r as SaveAnswer;
              if (saved.id) navigate(viewTo(saved.id), { replace: true, state: { view: saved.view } });
            }}
          />
        </div>
      </Section>
    </Page>
  );
}
