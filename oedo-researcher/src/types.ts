export interface ImageRef {
  readonly url: string;
  readonly width: number;
  readonly height: number;
}

export interface Author {
  readonly id: string;
  readonly username: string;
  readonly fullName: string | null;
  readonly isVerified: boolean;
}

export interface ResearchPost {
  readonly shortcode: string;
  readonly mediaId: string | null;
  readonly author: Author;
  readonly caption: string | null;
  readonly hashtags: readonly string[];
  readonly mentions: readonly string[];
  readonly takenAt: number | null;
  readonly likeCount: number;
  readonly commentCount: number;
  readonly postType: "photo" | "carousel";
  readonly images: readonly ImageRef[];
  readonly sourceQuery: string;
}

export interface ProfileDetails {
  readonly id: string;
  readonly username: string;
  readonly fullName: string | null;
  readonly biography: string | null;
  readonly externalUrl: string | null;
  readonly category: string | null;
  readonly isBusiness: boolean;
  readonly isVerified: boolean;
  readonly followerCount: number;
  readonly city: string | null;
  readonly address: string | null;
}

export interface Vendor {
  readonly username: string;
  readonly id: string;
  readonly fullName: string | null;
  readonly score: number;
  readonly reasons: readonly string[];
  readonly postCount: number;
  readonly totalLikes: number;
  readonly sampleCaptions: readonly string[];
  readonly booths: readonly string[];
  readonly hashtags: readonly string[];
  readonly details: ProfileDetails | null;
}

export interface CapturedQuery {
  readonly docId: string;
  readonly friendly: string;
  readonly variables: Record<string, unknown>;
}

export interface JobRecord {
  readonly state: "parked" | "running";
  readonly reason: string;
  readonly message: string;
  readonly operation: string;
  readonly posts: number;
  readonly parkedAt: string;
}

export interface QueryState {
  readonly cursor: string | null;
  readonly pages: number;
  readonly done: boolean;
}

export interface ResearchState {
  readonly queries: Readonly<Record<string, QueryState>>;
  readonly profileQuery: CapturedQuery | null;
  readonly posts: number;
  readonly images: number;
  readonly skippedVideos: number;
  readonly vendors: number;
}
