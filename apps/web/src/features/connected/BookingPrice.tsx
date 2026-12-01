import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { featureRpc } from "../../data/feature-records";
import { useAuth } from "../../data/auth";
import { Feedback, Skeleton } from "../../components/UI";
import styles from "./BookingSchedule.module.css";

export const priceSchema = z.object({
  policy_date: z.iso.date(),
  use_type: z.string(),
  period: z.string(),
  minutes: z.number(),
  adults: z.number().int(),
  children: z.number().int(),
  rental_centavos: z.number().int().nullable(),
  bond_centavos: z.number().int().nullable(),
  reservation_centavos: z.number().int().nullable(),
  total_centavos: z.number().int().nullable(),
  hourly_day_centavos: z.number().int().nullable(),
  hourly_night_centavos: z.number().int().nullable(),
  notes: z.array(z.string()),
});
const money = (value: number) =>
  new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(
    value / 100,
  );
/** 20% of the Total Booking Fee, the booker's minimum downpayment. */
export const downpaymentCentavos = (total: number) => Math.ceil(total * 0.2);
/** Greyed-out downpayment shown before Pay Now or Hold Booking (owner
 *  request, 1 December 2026). Display only; nothing is submitted. */
export function DownpaymentField({
  total,
  id = "booking-downpayment",
}: {
  total: number | null;
  id?: string;
}) {
  return (
    <>
      <label className={styles.downpayment} htmlFor={id}>
        Downpayment (20% of Total Booking Fee)
        <input
          id={id}
          disabled
          aria-describedby={`${id}-note`}
          value={
            total === null
              ? "Office will confirm the fee"
              : money(downpaymentCentavos(total))
          }
        />
      </label>
      <p id={`${id}-note`} className={styles.downpaymentNote}>
        Whether you choose Pay Now or Hold Booking, you need to pay a
        downpayment of at least 20% of the Total Booking Fee to confirm your
        booking.
      </p>
    </>
  );
}
export function PriceBreakdown({
  price,
}: {
  price: z.infer<typeof priceSchema>;
}) {
  return (
    <section className={styles.price} aria-label="Booking Fee">
      <h3>Booking Fee</h3>
      <dl className="detail-list">
        <div>
          <dt>Selected duration</dt>
          <dd>{price.minutes / 60} hours</dd>
        </div>
        <div>
          <dt>Use</dt>
          <dd>
            {(
              {
                hall: "Function Hall",
                "court-sports": "Court — sports",
                "court-function": "Court — special function",
                "pool-exclusive": "Pool — exclusive use",
                "pool-individual": "Pool — individual admission",
              } as Record<string, string>
            )[price.use_type] ?? price.use_type}
          </dd>
        </div>
        <div>
          <dt>Rental</dt>
          <dd>
            {price.rental_centavos === null
              ? "Office confirmation needed"
              : money(price.rental_centavos)}
          </dd>
        </div>
        {price.bond_centavos !== null && (
          <div>
            <dt>Refundable bond</dt>
            <dd>{money(price.bond_centavos)}</dd>
          </div>
        )}
        {price.rental_centavos !== null && price.bond_centavos !== null && (
          <div>
            <dt>Rental + refundable bond</dt>
            <dd>{money(price.rental_centavos + price.bond_centavos)}</dd>
          </div>
        )}
        {price.hourly_day_centavos !== null &&
          price.hourly_night_centavos !== null && (
            <div>
              <dt>Published hourly rates</dt>
              <dd>
                {money(price.hourly_day_centavos)} daytime /{" "}
                {money(price.hourly_night_centavos)} nighttime
              </dd>
            </div>
          )}
        {price.use_type === "pool-individual" && (
          <div>
            <dt>Guests</dt>
            <dd>
              {price.adults} adults · {price.children} children
            </dd>
          </div>
        )}
        <div>
          <dt>
            <strong>Total Booking Fee</strong>
          </dt>
          <dd>
            {price.total_centavos === null ? (
              "Office confirmation needed"
            ) : (
              <strong>{money(price.total_centavos)}</strong>
            )}
          </dd>
        </div>
      </dl>
      {price.total_centavos !== null && (
        <p>
          <strong>
            Minimum Reservation Payment:{" "}
            {money(downpaymentCentavos(price.total_centavos))}
          </strong>
        </p>
      )}
      <p>
        Reservation fee of 20% of the total booking fee must be paid to confirm
        your booking.
      </p>
      {price.total_centavos === null && (
        <p>
          Office must confirm the full booking fee for this selection before
          payment. No payment amount is assumed.
        </p>
      )}
    </section>
  );
}
export default function BookingPrice({ id }: { id: string }) {
  const auth = useAuth();
  const preview = auth.preview || !!auth.rolePreview || !!auth.memberPreview;
  const query = useQuery({
    queryKey: ["booking-price", auth.userId, id],
    enabled: !!auth.userId && !preview,
    retry: false,
    staleTime: 300000,
    queryFn: async () =>
      z
        .object({ quote: priceSchema.nullable() })
        .parse(await featureRpc("bfe_booking_price", { p_id: id })),
  });
  if (preview) return <p>Booking Fees are not shown in account preview.</p>;
  if (query.isPending)
    return <Skeleton variant="section" label="Loading price estimate" />;
  if (query.isError)
    return (
      <>
        <p>Price estimate unavailable. Office can confirm the fee.</p>
        <Feedback error={query.error} />
      </>
    );
  return query.data?.quote ? (
    <PriceBreakdown price={query.data.quote} />
  ) : (
    <p>
      No price estimate was saved with this earlier booking. Office confirms its
      fee.
    </p>
  );
}
