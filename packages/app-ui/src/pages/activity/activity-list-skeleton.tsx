import { SkeletonBlock as Block, SkeletonRegion as Region } from "@/components/layout/skeleton";
import { COLLECTION_CARD_CLASS } from "@/components/layout/collection-item-card";
import { t } from "@/lib/i18n";

export function ActivityListSkeleton(): JSX.Element {
  return (
    <Region label={t("activity.loadingActivity")}>
      <div className="activity-feed">
        {[0, 1].map((section) => (
          <div key={section}>
            <div className="activity-section-heading">
              <Block className="h-3 w-16" />
            </div>
            <div className="activity-items">
              {["w-4/5", "w-3/5"].map((line) => (
                <div key={line} className={`activity-item ${COLLECTION_CARD_CLASS}`}>
                  <div className="activity-source">
                    <Block className="size-8" />
                    <div className="activity-copy">
                      <Block className="h-3 w-16" />
                      <Block className={`h-3 ${line}`} />
                      <Block className="h-2.5 w-1/3" />
                    </div>
                    <Block className="h-2.5 w-6" />
                  </div>
                  <div className="activity-clear" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Region>
  );
}
