declare module 'picomatch/posix' {
    type PicomatchOptions = {
        dot?: boolean;
        posix?: boolean;
        nocase?: boolean;
        windows?: boolean;
        [key: string]: unknown;
    };
    type Matcher = ((str: string) => boolean) & {
        test?: (str: string) => boolean;
    };
    function picomatch(glob: string | string[], options?: PicomatchOptions, returnState?: boolean): Matcher;
    namespace picomatch {
        /** Splits a pattern into its literal leading directory (`base`) and the rest. */
        function scan(glob: string, options?: PicomatchOptions): { base: string };
    }
    export default picomatch;
}
