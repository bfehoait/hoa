import LoadingImage from "../../components/LoadingImage";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ImagePlus } from "lucide-react";
import { publicationAudiencesSchema } from "../../../../../packages/shared/src/publication-audiences";
import AudiencePicker from "../../components/AudiencePicker";
import {
  baselineModule,
  fieldVisible,
} from "../../../../../packages/shared/src/baseline";
import {
  featureFieldHint,
  featureInputSchema,
  liveFieldLabel,
  publicationLinksSchema,
  titleCase,
  type FeatureRecord,
} from "../../../../../packages/shared/src/feature-records";
import { featureRpc } from "../../data/feature-records";
import { Button, Feedback } from "../../components/UI";
import ListingMedia, {
  listingCover,
  listingModules,
  PublicationLinkFields,
  uploadListingCover,
  type PublicationLink,
} from "./ListingMedia";
import ItemRows from "./ItemRows";
import styles from "./LiveFeature.module.css";
import { manilaInstant } from "../../../../../packages/shared/src/operations";

/** Fields the server stores as newline-separated text but a person enters as a
 *  list. Only the entry changes; the stored value and its validation do not. */
const LIST_FIELDS = ["items", "drivers", "positions"];

type Payload = {
  title: string;
  detail: string;
  fields: Record<string, string>;
  consent: boolean;
  links: PublicationLink[];
  cover: Blob | null;
  expires: string | null;
  audiences: string[] | null;
};
// Matches migrations 096-098 and 108: carpools are published on posting and never wait
// for office approval, so the departure date must be from today (Asia/Manila)
// up to a year ahead; the server refuses anything else.
function carpoolDateRange() {
  const day = (at: number) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(
      new Date(at),
    );
  return { min: day(Date.now()), max: day(Date.now() + 365 * 86400000) };
}
export default function FeatureSubmissionForm({
  module,
  editing,
  initialFields = {},
  clientId,
  publishable,
  directPublish = false,
  onSaved,
  onBusyChange,
  onRecordSaved,
}: {
  module: string;
  editing: FeatureRecord | null;
  initialFields?: Record<string, string>;
  clientId: string;
  publishable: boolean;
  directPublish?: boolean;
  onSaved: (message: string) => void;
  onBusyChange: (busy: boolean) => void;
  onRecordSaved: () => void;
}) {
  const definition = baselineModule(module),
    cache = useQueryClient(),
    prefix = useId();
  const announcement = module === "publishing";
  const candidate = module === "election-candidates";
  const media = listingModules.includes(module) || announcement || candidate;
  // Owner request, 19 November 2026: community listings must give publication
  // consent before they can be submitted.
  // Owner request, 25 November 2026: carpools are published to other
  // homeowners and renters as soon as they are posted (migrations 096, 098), so
  // consent is required.
  const carpool = module === "carpools";
  const consentRequired =
    directPublish || carpool || listingModules.includes(module);
  // Owner request, 20 November 2026: Post a listing uses Title Case labels.
  const listing = listingModules.includes(module);
  const heading = (text: string) => titleCase(text);
  const fieldLabel = (text: string) => heading(liveFieldLabel(text));
  // Fields can depend on an earlier answer (see BaselineField.showWhen), so the
  // selects those fields depend on are controlled; everything else stays
  // uncontrolled and is read from FormData on submit.
  const drivers = useMemo(
    () =>
      Array.from(
        new Set(
          definition.fields
            .map((f) => f.showWhen?.key)
            .filter((key): key is string => !!key),
        ),
      ),
    [definition],
  );
  const [answers, setAnswers] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      drivers.map((key) => [
        key,
        editing?.fields?.[key] ?? initialFields[key] ?? "",
      ]),
    ),
  );
  const shownFields = definition.fields.filter(
    (f) =>
      fieldVisible(f, answers) && !(directPublish && f.key === "attachments"),
  );
  const [links, setLinks] = useState<PublicationLink[]>([]),
    [cover, setCover] = useState<Blob | null>(null),
    [photoName, setPhotoName] = useState("");
  const [preview, setPreview] = useState<string | null>(null),
    [preparing, setPreparing] = useState(false),
    [validation, setValidation] = useState<Error | null>(null);
  const [recordSaved, setRecordSaved] = useState(false);
  const saved = useRef<{
    id: string;
    linksDone: boolean;
    coverDone: boolean;
    removed: boolean;
    coverPath: string | null;
  } | null>(null);
  const payload = useRef<Payload | null>(null);
  const previewUrl = useRef<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    };
  }, []);
  function clearCover() {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = null;
    setPreview(null);
    setCover(null);
    setPhotoName("");
  }
  const mutation = useMutation({
    mutationFn: async (input: Payload) => {
      if (!saved.current) {
        const result = await featureRpc(
          editing
            ? "bfe_revise_listing"
            : directPublish && announcement
              ? "bfe_submit_announcement"
              : "bfe_submit_feature",
          {
            ...(editing
              ? { p_id: editing.id, p_version: editing.version }
              : { p_client: clientId, p_module: module }),
            p_title: input.title,
            p_detail: input.detail,
            p_fields: input.fields,
            p_consent: input.consent,
            ...(directPublish && announcement && !editing
              ? { p_audiences: input.audiences }
              : {}),
          },
        );
        saved.current = {
          id: editing?.id ?? z.uuid().parse(result),
          linksDone: false,
          coverDone: false,
          removed: false,
          coverPath: null,
        };
        setRecordSaved(true);
        onRecordSaved();
      }
      const stage = saved.current;
      if (input.links.length && !stage.linksDone) {
        await featureRpc("bfe_save_listing_links", {
          p_record: stage.id,
          p_links: input.links,
        });
        stage.linksDone = true;
      }
      if (input.cover && !stage.coverDone) {
        if (editing && !stage.removed) {
          await featureRpc("bfe_remove_listing_cover", { p_record: stage.id });
          stage.removed = true;
        }
        stage.coverPath = await uploadListingCover(stage.id, input.cover);
        stage.coverDone = true;
      }
      if (announcement && directPublish) {
        await featureRpc("bfe_publish_announcement", {
          p_id: stage.id,
          p_title: input.title,
          p_detail: input.detail,
          p_fields: input.fields,
          p_expires: input.expires,
          p_cover_path: stage.coverPath,
        });
      }
    },
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ["feature-records"] });
      await cache.invalidateQueries({ queryKey: ["listing-media"] });
      onSaved(
        announcement && directPublish
          ? "Announcement published."
          : carpool && !editing
            ? "Your carpool is now live. Other homeowners and renters have been notified."
            : "Your submission was saved. Office review is pending.",
      );
    },
  });
  const busy = preparing || mutation.isPending;
  useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange(false), [onBusyChange]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (saved.current && payload.current) {
      mutation.mutate(payload.current);
      return;
    }
    const values = new FormData(event.currentTarget);
    const audiences =
      directPublish && announcement
        ? publicationAudiencesSchema.safeParse(values.getAll("audience"))
        : null;
    if (audiences && !audiences.success) {
      setValidation(new Error(audiences.error.issues[0].message));
      event.currentTarget
        .querySelector<HTMLElement>('[name="audience"]')
        ?.focus();
      return;
    }
    // Keep the legacy field valid; the server saves the full selection with
    // the draft before any image upload and uses it when publishing or retrying.
    const audienceLabels: Record<string, string> = {
      members: "All members",
      homeowner: "Homeowners",
      renter: "Renters",
      board: "Board",
      security: "Security",
      driver: "Drivers",
    };
    const parsed = featureInputSchema(module).safeParse({
      title: values.get("recordTitle"),
      detail: values.get("recordDetail"),
      fields: Object.fromEntries(
        definition.fields.map((f) => [
          f.key,
          f.key === "audience" && audiences?.success
            ? audienceLabels[audiences.data[0]]
            : shownFields.includes(f)
              ? String(values.get(f.key) ?? "").trim()
              : "",
        ]),
      ),
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const key =
        issue.path[0] === "fields"
          ? String(issue.path[1])
          : issue.path[0] === "title"
            ? "recordTitle"
            : "recordDetail";
      setValidation(new Error(issue.message));
      event.currentTarget
        .querySelector<HTMLElement>(`[name="${CSS.escape(key)}"]`)
        ?.focus();
      return;
    }
    if (carpool) {
      const { min, max } = carpoolDateRange();
      const date = parsed.data.fields.date ?? "";
      if (date < min || date > max) {
        setValidation(
          new Error("Choose a departure date from today up to one year ahead."),
        );
        event.currentTarget
          .querySelector<HTMLElement>('[name="date"]')
          ?.focus();
        return;
      }
    }
    const parsedLinks = publicationLinksSchema.safeParse(links);
    if (!parsedLinks.success) {
      setValidation(new Error(parsedLinks.error.issues[0].message));
      return;
    }
    const consent = values.get("consent") === "on";
    if (
      (cover ||
        links.length ||
        directPublish ||
        (publishable && consentRequired)) &&
      !consent
    ) {
      setValidation(
        new Error(
          directPublish
            ? "Confirm that this announcement may be published to the selected audience."
            : carpool
              ? "Tick the permission box so your carpool can be shown to your neighbours."
              : consentRequired
                ? "Tick the permission box so the office can publish your listing after review."
                : "Choose publication consent before attaching a photo or public contact links.",
        ),
      );
      event.currentTarget
        .querySelector<HTMLElement>('[name="consent"]')
        ?.focus();
      return;
    }
    setValidation(null);
    payload.current = {
      ...parsed.data,
      consent,
      links: parsedLinks.data,
      cover,
      audiences: audiences?.success ? audiences.data : null,
      expires: directPublish
        ? manilaInstant(String(values.get("publicationExpiry") ?? ""))
        : null,
    };
    mutation.mutate(payload.current);
  }
  return (
    <form
      className={`${styles.form} ${directPublish ? styles.announcementForm : ""}`}
      onSubmit={submit}
    >
      <p className={styles.formHelp}>
        {directPublish
          ? "Post this announcement to the selected audience."
          : "Required fields are marked. Submitting does not publish or approve this record."}
      </p>
      {recordSaved && (
        <p className={styles.notice} role="status">
          {directPublish
            ? "The announcement is saved, but publication has not been confirmed. Retry below or open the saved announcement. Retrying does not create a duplicate."
            : "Your submission is saved. Photo or link changes are not yet fully confirmed. Retry below, or open the saved submission to check them. Retrying does not create another submission."}
        </p>
      )}
      <fieldset className={styles.formFields} disabled={busy || recordSaved}>
        <label>
          Title{" "}
          <span className={styles.fieldTag} aria-hidden="true">
            Required
          </span>
          <input
            aria-label="Title"
            name="recordTitle"
            defaultValue={editing?.title}
            required
            minLength={3}
            maxLength={120}
          />
        </label>
        <label>
          Details{" "}
          <span className={styles.fieldTag} aria-hidden="true">
            Required
          </span>
          <textarea
            aria-label="Details"
            name="recordDetail"
            defaultValue={editing?.detail}
            required
            minLength={10}
            maxLength={5000}
          />
        </label>
        {!directPublish &&
          shownFields.some((f) => f.type === "time" || f.type === "date") && (
            <p className={styles.formHelp}>
              Dates and times use Philippine time.
            </p>
          )}
        {shownFields.map((f) => {
          if (directPublish && f.key === "audience")
            return (
              <AudiencePicker
                key={f.key}
                error=""
                disabled={busy || recordSaved}
                onChange={() => setValidation(null)}
              />
            );
          if (directPublish && f.key === "date")
            return (
              <input
                key={f.key}
                type="hidden"
                name="date"
                value={new Intl.DateTimeFormat("en-CA", {
                  timeZone: "Asia/Manila",
                  year: "numeric",
                  month: "2-digit",
                  day: "2-digit",
                }).format(new Date())}
              />
            );
          const label =
              directPublish && f.key === "audience"
                ? "Audience"
                : announcement && f.key === "attachments"
                  ? "Image or attachment notes"
                  : module === "carpools" && f.key === "pickup"
                    ? // Owner wording, 1 December 2026.
                      "Pick up Address"
                    : fieldLabel(f.label),
            hint =
              announcement && f.key === "attachments"
                ? "Optional notes only. Attach the actual image under Cover image below."
                : featureFieldHint(module, f.key),
            id = prefix + f.key;
          const options =
            f.key === "assignedTo"
              ? f.options?.filter((option) => !option.startsWith("Demo staff"))
              : f.options;
          const drives = drivers.includes(f.key);
          const because = f.showWhen
            ? fieldLabel(
                definition.fields.find((d) => d.key === f.showWhen?.key)
                  ?.label ?? f.showWhen.key,
              )
            : "";
          return (
            <div key={f.key} className={styles.fieldGroup}>
              <label htmlFor={id}>
                {label}
                <span className={styles.fieldTag} aria-hidden="true">
                  {f.required ? "Required" : "Optional"}
                </span>
              </label>
              {options ? (
                <select
                  id={id}
                  name={f.key}
                  aria-label={label}
                  aria-describedby={
                    [hint ? id + "-hint" : "", drives ? id + "-drives" : ""]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                  required={f.required}
                  {...(drives
                    ? {
                        value: answers[f.key] ?? "",
                        onChange: (event: ChangeEvent<HTMLSelectElement>) =>
                          setAnswers((prev) => ({
                            ...prev,
                            [f.key]: event.target.value,
                          })),
                      }
                    : {
                        defaultValue:
                          editing?.fields?.[f.key] ??
                          initialFields[f.key] ??
                          "",
                      })}
                >
                  <option value="">Choose</option>
                  {options.map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </select>
              ) : LIST_FIELDS.includes(f.key) ? (
                <ItemRows
                  id={id}
                  name={f.key}
                  label={label}
                  titleCase={listing}
                  required={f.required}
                  defaultValue={
                    editing?.fields?.[f.key] ?? initialFields[f.key] ?? ""
                  }
                  placeholder={
                    f.key === "items" ? "Item and quantity" : undefined
                  }
                />
              ) : f.type === "textarea" ? (
                <textarea
                  id={id}
                  name={f.key}
                  aria-label={label}
                  aria-describedby={hint ? id + "-hint" : undefined}
                  defaultValue={editing?.fields?.[f.key]}
                  required={f.required}
                  maxLength={2000}
                />
              ) : (
                <input
                  id={id}
                  name={f.key}
                  aria-label={label}
                  aria-describedby={hint ? id + "-hint" : undefined}
                  defaultValue={editing?.fields?.[f.key]}
                  type={f.type ?? "text"}
                  required={f.required}
                  min={
                    carpool && f.key === "date" ? carpoolDateRange().min : f.min
                  }
                  max={
                    carpool && f.key === "date" ? carpoolDateRange().max : f.max
                  }
                  step={
                    f.type === "number"
                      ? ["capacity", "places", "passengers", "seats"].includes(
                          f.key,
                        )
                        ? "1"
                        : "0.01"
                      : undefined
                  }
                  maxLength={2000}
                />
              )}
              {hint && (
                <p id={id + "-hint"} className={styles.formHelp}>
                  {hint}
                </p>
              )}
              {f.showWhen && (
                <p className={styles.formHelp}>
                  Asked because “{because}” is “{answers[f.showWhen.key]}”.
                </p>
              )}
              {drives && (
                <p id={id + "-drives"} className={styles.formHelp}>
                  Your choice here decides which questions follow.
                </p>
              )}
            </div>
          );
        })}
        {directPublish && (
          <label>
            Hide announcement after
            <input name="publicationExpiry" type="datetime-local" required />
            <span className={styles.formHelp}>
              The announcement is published immediately and hidden after this
              time (Philippine time). Choose a date within one year.
            </span>
          </label>
        )}
        {media && (
          <section
            className={styles.mediaComposer}
            aria-label="Photo and publication links"
          >
            <h4>
              {announcement
                ? "Cover image (optional)"
                : candidate
                  ? "Candidate photo & information links"
                  : heading(
                      module === "businesses"
                        ? "Business logo & links"
                        : "Photo & publication links",
                    )}
            </h4>
            <p className={styles.formHelp}>
              {announcement
                ? "Optional. Add an image you have permission to share."
                : "Optional. One cover photo and up to five HTTPS links. They stay private until staff review and publication. Only upload an image you may share."}
            </p>
            {editing && (
              <>
                <ListingMedia id={editing.id} />
                <p className={styles.formHelp}>
                  A new photo replaces the current cover after saving. Adding
                  links below replaces the saved link list; leaving them empty
                  keeps existing links.
                </p>
              </>
            )}
            <label className={styles.imagePicker}>
              <span className={styles.imagePickerLabel}>
                {candidate
                  ? "Candidate photo"
                  : heading(
                      module === "businesses" ? "Business logo" : "Cover photo",
                    )}
              </span>
              <input
                className={styles.imageInput}
                type="file"
                aria-label={
                  candidate
                    ? "Candidate photo"
                    : heading(
                        module === "businesses"
                          ? "Business logo"
                          : "Cover photo",
                      )
                }
                accept="image/jpeg,image/png,image/webp"
                onChange={async (event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  setPreparing(true);
                  setValidation(null);
                  clearCover();
                  try {
                    const blob = await listingCover(file);
                    if (!mounted.current) return;
                    previewUrl.current = URL.createObjectURL(blob);
                    setPreview(previewUrl.current);
                    setCover(blob);
                    setPhotoName(file.name);
                  } catch (error) {
                    setValidation(
                      error instanceof Error
                        ? error
                        : new Error("Choose another photo."),
                    );
                  } finally {
                    if (mounted.current) setPreparing(false);
                  }
                }}
              />
              <span className={styles.imagePickerVisual}>
                <ImagePlus size={24} aria-hidden="true" />
                <span>
                  <strong>{photoName ? "Change image" : "Choose image"}</strong>
                  <small>{photoName || "JPEG, PNG or WebP · Up to 8 MB"}</small>
                </span>
              </span>
            </label>
            <p className={styles.formHelp}>
              JPEG, PNG or WebP up to 8 MB. Your image is resized automatically.
            </p>
            {preparing && <p role="status">Preparing photo…</p>}
            {preview && (
              <>
                <LoadingImage
                  src={preview}
                  className={styles.photoPreview}
                  alt="Selected cover preview"
                />
                <p className={styles.formHelp}>
                  {photoName} · Ready to attach when submitted
                </p>
                <Button type="button" secondary onClick={clearCover}>
                  Remove selected photo
                </Button>
              </>
            )}
            {!announcement && (
              <PublicationLinkFields
                titleCase={listing}
                links={links}
                onChange={setLinks}
                disabled={busy || recordSaved}
              />
            )}
          </section>
        )}
        {publishable && (
          <label className={styles.check}>
            <input
              type="checkbox"
              name="consent"
              defaultChecked={editing?.publication_consent}
              required={consentRequired}
            />
            <span>
              {directPublish ? (
                "I have permission to share this announcement and image with the chosen audience."
              ) : carpool ? (
                <>
                  I allow this carpool's title and description to be shown to
                  other homeowners and renters as soon as I post it. Pickup,
                  destination and contact details stay private.{" "}
                  <span className={styles.fieldTag} aria-hidden="true">
                    Required
                  </span>
                </>
              ) : (
                <>
                  I allow reviewed public text
                  {announcement
                    ? " and the selected image"
                    : media
                      ? ", the selected photo and these specific links"
                      : ""}{" "}
                  to be published to the selected community audience. Private
                  submitted fields stay restricted.
                  {consentRequired && (
                    <>
                      {" "}
                      <span className={styles.fieldTag} aria-hidden="true">
                        Required
                      </span>
                    </>
                  )}
                </>
              )}
            </span>
          </label>
        )}
      </fieldset>
      <Feedback error={validation ?? mutation.error} />
      <div className="form-actions">
        <Button type="submit" pending={mutation.isPending} disabled={preparing}>
          {directPublish
            ? recordSaved
              ? "Retry publication"
              : "Publish announcement"
            : recordSaved
              ? announcement
                ? "Retry image upload"
                : heading("Retry photo and links")
              : carpool && !editing
                ? "Post carpool"
                : heading("Submit for review")}
        </Button>
        {recordSaved && (
          <Button
            type="button"
            secondary
            disabled={busy}
            onClick={async () => {
              await cache.invalidateQueries({ queryKey: ["feature-records"] });
              await cache.invalidateQueries({ queryKey: ["listing-media"] });
              onSaved(
                "Submission saved. Check the photo and links in My submissions; they may still need attention before review.",
              );
            }}
          >
            Open saved submission
          </Button>
        )}
      </div>
    </form>
  );
}
