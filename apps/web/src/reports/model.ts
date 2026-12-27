export type ReportInput = {
  groups: { name: string; cents: number[] }[];
};

export type ReportProgress = {
  workflowId?: string;
  jobs: {
    key: string;
    status: string;
    cents?: number;
    worker?: string;
    attempts?: number;
  }[];
};
